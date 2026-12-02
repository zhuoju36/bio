# ADR-0016：LLM 是一等调用方，不是一等层

- **状态**：已接受
- **日期**：2026-11-20
- **影响**：`ctx.bio.tools` 工具注册表、`bio-plugin-ai` 的定位、跨插件协作的两种形态、MCP 的引入方式

---

## 背景

需求是"CAD 的功能要给 LLM 调用"。讨论中发现三件事需要先定，否则实现会长歪：

1. **接口怎么给**——工具调用、MCP、DSL、命令行，选哪个；
2. **放在哪一层**——LLM 的能力获取，和"LLM 能否驱动所有插件协作"是同一个问题；
3. **它算不算一等公民**——如果算，算在哪一层。

其中第 3 条最要紧。含糊过去的代价是：某个功能为了省事直接调模型，
一年之后没人说得清"这个结果到底是算出来的还是猜出来的"。

---

## 决策

### 一、能力先于模型：工具契约是**平台服务**，不是插件间私有约定

新增 `ctx.bio.tools`，与既有的 `ctx.bio.plugins` 同构：

```ts
interface ToolRegistry {
  register(descriptor: ToolDescriptor): Disposable
  list(): readonly ToolDescriptor[]
  get(name: string): ToolDescriptor | undefined
}

interface ToolDescriptor {
  readonly name: string                  // 'cad.break_at_intersections'
  readonly description: string           // 给模型看：什么时候用我
  readonly parameters: ParameterSpec     // DSL，不是手写 JSON Schema
  readonly output: { schema: ValueSpec; render(args, value): Content[] }
  readonly execution: 'server' | 'client'
  readonly execute(args, exec): Promise<unknown>
}
```

三个要点：

- **契约下沉到 `bio-sdk`**，插件之间不互相 import。`bio-plugin-ai` 不需要依赖
  `bio-plugin-cad`，与 [ADR-0002](0002-cordis-adapter-layer.md) 一致。
- **`parameters` 是 DSL 而非 JSON Schema**，参数类型由它推导。否则"命令注册表一份
  + 工具 schema 一份"，两份漂移只是时间问题。
- **返回值类型由 `output.schema` 推导**，不由 `execute` 的返回类型反推。
  试过后者：`execute` 的入参类型来自 `parameters`，`P` 又要从 `parameters` 推，
  三者成环，TypeScript 在环上退化成 `unknown`，而报错落在 `render` 里、
  指不出根因。改成"两边都从声明推"之后，`execute` 的返回值得被 schema 检查，
  参数与输出也就对称了。
- **返回值类型由 `output.schema` 推导**，不由 `execute` 的返回类型反推。
  试过后者：`execute` 的入参类型来自 `parameters`，`P` 又要从 `parameters` 推，
  三者成环，TypeScript 在环上退化成 `unknown`，而报错落在 `render` 里、
  指不出根因。改成"两边都从声明推"之后，`execute` 的返回值得被 schema 检查，
  参数与输出也就对称了。
- **规范值与呈现分离**：`execute` 返回结构化的规范值（`{ created, removed, count }`），
  `render` 只负责生成给模型看的一句话。程序化调用与 UI 卡片都用规范值，不解析散文。

配套一条硬约束：**呈现函数必须是 `(args, result)` 的纯函数**。原因是它在**会话回放**时
会重新执行。因此工具入参必须自足——带 `ids` 与几何参数，而不是"对当前选中项操作"。
这条会反过来约束工具 schema 的设计，必须一开始就定。

### 二、LLM 是最外圈的入站适配器，与 GUI / HTTP / 脚本平级

```
        ┌──────────── 调用方（都不是真相来源）────────────┐
        │  人(GUI)    脚本/CI    外部 agent     LLM      │
        └──────┬─────────┬──────────┬──────────┬────────┘
               └─────────┴────┬─────┴──────────┘
                              ▼
                 ┌─────────────────────────┐
                 │ 策略层  tools/pre-execute │ 权限/确认/沙箱/审计
                 └───────────┬─────────────┘
                             ▼
                 ┌─────────────────────────┐
                 │ 能力层  ctx.bio.tools    │
                 └───────────┬─────────────┘
                             ▼
                 ┌─────────────────────────┐
                 │ 状态层  document / undo  │ ← 真相在这里
                 └─────────────────────────┘
```

**MCP 不是层，是"外部 host 的入口"。** 结论与 DSH 的实现一致：它自己的文件、shell、
浏览器工具全是原生 Cordis 插件，MCP 客户端只用来接第三方 server，且外部工具
"register on `ctx.tools`"。因此：

- **插件之间不用 MCP**——同容器内用 `ctx.bio.tools` 直接调用；
- **对外部 agent 才开 MCP**，由同一份 `ToolDescriptor` **生成**，不手写第二份；
- 方向只能是 `契约 → MCP`，不能是 `MCP → 契约`。

### 三、三条不让模型进入的边界

| 边界 | 不允许 | 必须 |
|---|---|---|
| **唯一入口** | 用户点"修剪"绕去模型 | 确定性路径保持确定性：离线可用、毫秒级、可回归测试 |
| **状态所有权** | 模型持有图纸 / 工程模型 / 计算结果 | 模型只引用 id；状态留在插件里，避免双写 |
| **事务边界** | 由模型决定撤销分组 | 一次命令 = 一个撤销步，由 `CommandStack` 保证，与调用方无关 |

### 四、跨插件协作分两种，判据是"接口说得清吗"

```
确定性协作（不过模型）              意图性协作（模型编排）
────────────────────              ─────────────────────
插件 ─契约/事件→ 插件              用户意图 → 模型 → N 次工具调用
数据流、单位、坐标系、衍生模型        跨专业模糊任务
可测试、可缓存、可复现               需要解释、需要重试、需要选路
```

**判据：两个插件之间的接口说得清楚，就不让 LLM 参与。**

- 说得清 → 契约调用或事件订阅。取模型、荷载传递、单位换算、BIM 衍生都属于这类，
  过模型是纯粹的成本与风险。
- 说不清 → 模型编排。"把这三层加固一下顺便出图"这类任务需要读图、判断、试错，
  这是模型真实的价值所在。

[ADR-0001](0001-federated-discipline-models.md) 的组合式架构让第二类**真实存在**：
没有哪个专业插件拥有全局知识。模型的定位因此是**选路者**，不是**计算者**。

### 五、硬红线：模型选路，不算数；可以提议，不能判定

| 模型可以做 | 模型不可以做 |
|---|---|
| 决定调哪个工具、按什么顺序 | 算出任何一个数值 |
| 解释结果、写说明 | 判定计算结果是否合格 |
| 提议方案、提出重试策略 | 仲裁跨专业冲突 |
| 在失败后换一条路 | 修改溯源信息 |

跨专业冲突的仲裁走 [ADR-0006](0006-vertical-recompute-horizontal-reconciliation.md)
的核对规则，**不能走模型**。否则同一输入、两次运行、两个结论——工程软件不接受这种不确定性。

这是"一切数值来自真实链路"的同一条原则的延伸：**数值来自链路，判定来自规则，
模型只负责把人的意图翻译成链路调用。**

### 六、模型不可用时，系统必须完整可用

任何功能都不得变成"只有模型能触发"。CAD 插件当前能在无 AI 时独立工作，
这是必须守住的资产，也是"一等调用方"与"唯一入口"的分界。

具体到清单：`bio-plugin-ai` 对其他插件只有软依赖（`recommends`），
没有它时其余插件照常加载、界面照常渲染。缺失时如实报告，不静默降级。

### 七、工具表受三条约束

| 约束 | 原因 |
|---|---|
| **按 profile 作用域** | 全部插件工具都注册进来会到 100+，模型选不动 |
| **顺序与内容稳定** | 工具定义的任何变动会让 KV 缓存从第一个变化的 schema token 起失效 |
| **分层加载** | 核心几何工具常驻，专业工具（求解、校核）按需披露 |

### 八、要不要问用户，按**可逆性**判定，不按"听起来危不危险"

工具声明 `impact`：

| 值 | 含义 | 需要确认 |
|---|---|---|
| `read` | 不改任何东西（查询、求交） | 否 |
| `reversible` | 只改内存，撤销或重新读入即可恢复（改图元、改容器） | 否 |
| `irreversible` | 会写盘或删除，用户拿不回来 | **是** |

**缺省是 `irreversible`——故意选不安全的方向**：漏标只会多问一次，
不会静默写掉用户的文件。

闸门在 `runTool` 里、参数校验**之后**：

- 不可恢复且未确认 → 返回 `{ ok: false, requiresConfirmation: true }`，**不执行**；
- 问过用户之后，带 `execution.confirmed = true` 重试同一次调用。

`confirmed` 是**执行上下文的能力，不是工具参数**——放进 `args` 里，
模型就能自己把自己放行。这条和"模型可以提议、不能判定"是同一件事。

于是全部 25 个 CAD 工具里只有 `cad.save_dxf` 会问用户，其余改的都是内存。

---

## 理由

**为什么不让 LLM 当中央编排器？** 因为它会让系统的正确性变成概率性的：
模型服务一挂，全部协作失效；同一任务两次运行结果不同；离线不可用；
回归测试无法覆盖。而收益——"跨专业模糊任务能被处理"——只在前述"接口说不清"的那半边存在，
不需要为它牺牲另外半边。

**为什么强调"能力先于模型"？** 工具契约一旦建成，受益的是**所有**调用方：
GUI 可以从同一份契约自动生成 ribbon，脚本可以批量调用，CI 可以做回归，
外部 agent 可以接 MCP。反过来如果先做模型接入，契约会长成"某个模型需要的样子"，
换个模型就得重做。

**为什么把 MCP 排除在插件之间？** 同容器内的两次进程调用，序列化成本、schema 双写、
生命周期双份、`capabilities`/`recommends` 与 `tools/list` 两套协商机制——
全是净损失。MCP 的价值来自跨进程 + 跨信任边界 + 跨厂商，插件之间一条都不成立。

---

## 被否方案

| 方案 | 否决理由 |
|---|---|
| LLM 作为中央编排层，所有插件协作都过模型 | 确定性、可测性、离线可用性全丢；模型成为单点故障 |
| 插件之间用 MCP 交互 | 同容器内是净损失（序列化/schema 双写/双生命周期/双协商） |
| 工具 schema 直接手写在 MCP server 里 | 契约与 MCP 两份真相，必然漂移；TS 类型在边界上丢失 |
| 让模型持有图纸或在内存里维护编辑状态 | 双写；与 document 的真相冲突 |
| 跨专业冲突交给模型仲裁 | 不可复现、不可审计；违反 ADR-0006 |
| 先做模型接入，契约后补 | 契约会长成某个模型的形状，换模型重做 |
| 预览/呈现函数读取当前编辑器状态 | 会话回放时重算不出来，回放必炸 |

---

## 后果

**正面**
- 一套契约，四个调用方（GUI / 脚本 / CI / LLM），互不重复实现
- 模型不可用时可完整降级，工程软件的可测性与可审计性得以保留
- 换模型、加外部 agent 都不触碰 CAD 侧代码
- MCP 成为可选产物，成本接近零

**负面**
- 工具契约需要额外的前期投入（DSL、类型推导、参数校验），
  这部分收益要等到第二个调用方出现才明显
- 策略层（`pre-execute` / 确认 / 审计）是新增的基础设施，
  在只有 GUI 一个调用方时看起来像过度设计
- 每个工具都要维护"规范值 + 呈现"两套表达

**中立**
- 工具表的规模治理（profile 作用域、分层披露）留待工具数量真的上来再做
- 程序化工具调用（模型写一段代码批量调工具）暂不做，但契约已为其留出形状
- `bio-plugin-ai` 的会话、预算、上下文管理尚无实现

---

## 关联

- [ADR-0001](0001-federated-discipline-models.md)（组合式模型）· [ADR-0002](0002-cordis-adapter-layer.md)（Cordis 适配层）
  · [ADR-0005](0005-platform-facade-and-manifest.md)（平台门面）· [ADR-0006](0006-vertical-recompute-horizontal-reconciliation.md)（横向核对）
  · [ADR-0012](0012-discipline-profiles.md)（profile）· [ADR-0014](0014-loader-as-runtime-engine.md)（loader 引擎）
- 已落地：`packages/bio-core/src/tools.ts`（`ToolRegistry` + `defineTool`）、
  `packages/bio-host/src/services.ts` 的 `ctx.bio.tools`、
  `packages/bio-plugin-cad/src/{drawings,tools}.ts`（10 个服务端 `cad.*`）、
  `packages/bio-plugin-cad/client/{tool-table,tool-bridge}.js`
  （15 个客户端 `cad.*`，入口 `window.__draftTools`）
- 已落地：`packages/bio-plugin-ai/`（`ctx.ai.chat` 服务端代理 +
  客户端工具调用循环 `client/agent.js` + 面板），密钥留在服务端
- 已落地：确认闸门（`ToolImpact` + `runTool` + 面板内的确认按钮）
- 未落地：`pre-execute` 瀑布式策略（审计、沙箱、按 profile 收紧）、
  会话与预算的持久化、对外部 host 的 MCP 生成、
  结构化预览（`presentCall` 那一形态）
- 参考实现（同栈、Cordis）：`deepseek-harness` 的 `docs/cookbook/adding-a-tool.md`、
  `docs/tool-execution-pipeline.md`、`packages/mcp/mcp-client`。仅借模式，不引入依赖——
  它 vendor 的是 `@deepseek-ai/cordis` 4.0.5，本仓库使用上游 `cordis` 4.0.0-rc.13。
