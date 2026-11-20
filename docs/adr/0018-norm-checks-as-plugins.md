# ADR-0018：规范验算是一类可插拔插件——核心不含条文

- **状态**：已接受
- **日期**：2026-11-20
- **影响**：细化并取代 [ADR-0017](0017-struct-core-and-specializations.md) §四 中
  `checks` 的位置——验算**不是**特化插件的一项能力，而是与特化正交的独立插件类；
  `bio-struct-analysis` 增加「指标提供者」与「验算结果」契约；ADR-0004 的许可证禁令扩到条文文本
- **说明**：本文是设计决策，尚无实现

---

## 背景

[ADR-0017](0017-struct-core-and-specializations.md) §四 把 `checks` 放进了特化插件的
四项可选能力里（`groupKinds / extractor / loadGenerators / checks`）。这条是错的。

错在把两个**正交**的维度摞在了一起：

- **特化** = 结构类型：多高层、桥梁、塔架、光伏
- **规范** = 设计依据：中国 / 欧洲 / 美国；建筑规范 / 桥梁规范

一座多高层可以按 GB 50010 设计，也可以按 EN 1992；一座桥可以按 JTG 或 AASHTO。
两个维度自由组合，**验算属于后者**。

如果 `checks` 绑在特化插件里，插件数会变成两边相乘：

```
多高层 × GB建筑 / GB桥梁 / EN / US        = 4 个
桥梁   × …                               = 4 个
塔架   × …                               = 4 个
                                          ──── 共 12 个，每个都要复制一遍特化逻辑
```

解耦之后是加法：

```
特化：多高层 / 桥梁 / 塔架 / 光伏          4 个
规范：GB建筑 / GB桥梁 / EN / US            4 个
                                          ──── 共 8 个，各自只做自己那一半
```

---

## 决策

### 一、规范验算与特化、编排三者解耦

```
        ┌──────────── 规范验算插件（按设计依据选）────────────┐
        │  GB 建筑 · GB 桥梁(JTG) · EN · US · 地方标准 …      │
        └───────────────────────┬──────────────────────────┘
                                │ 只依赖：构件 + 内力 + 体系指标
        ┌───────────────────────▼──────────────────────────┐
        │  编排 workbench：跑分析 → 触发验算 → 汇总结果       │
        └───────────────────────┬──────────────────────────┘
                                │
        ┌───────────────────────▼──────────────────────────┐
        │  特化插件：多高层 / 桥梁 / 塔架 / 光伏              │
        │  提供「体系指标」（层间位移角、跨中挠度…）           │
        └──────────────────────────────────────────────────┘
```

装配由 profile 决定，组合自由：

```jsonc
// 多高层 + 中国建筑规范
[ { "id": "bio-struct-multistory" }, { "id": "bio-struct-norm-gb-building" } ]

// 同一个多高层模型 + 欧洲规范（对拍用）
[ { "id": "bio-struct-multistory" }, { "id": "bio-struct-norm-en" } ]

// 桥梁 + 公路桥规
[ { "id": "bio-struct-bridge" }, { "id": "bio-struct-norm-gb-bridge" } ]
```

### 二、规范插件提供三类能力，都可选

```ts
interface NormPlugin {
  readonly id: string                  // 'gb-building'
  readonly label: string               // 'GB 50010-2010（混凝土结构）'
  readonly codeNumbers: readonly string[]   // 写进 provenance 与计算书
  /** ① 组合规则：分项系数、组合值系数，可自动生成组合 */
  readonly combinationRules?: readonly CombinationRuleSpec[]
  /** ② 验算：条文 → 公式 → 利用率 → 三态结论 */
  readonly checks?: readonly CheckSpec[]
  /** ③ 构造要求：最小配筋率、锚固长度、箍筋间距… */
  readonly detailing?: readonly DetailingSpec[]
}
```

三者都产出**数据**，不改模型（除组合生成会往文档里加组合，那是可撤销的编辑）。

### 三、核心仓库不含任何条文文本

条文（限值、公式、系数表）**大量受著作权保护**，而且修订频繁。
核心只提供契约与机制，条文实现由用户/第三方插件提供——这与
[ADR-0004](0004-license-constraints.md)（许可证红线）同一条思路。

具体红线：

- 核心代码、示例、文档中**不出现**规范条文的完整文本或系数表；
- 测试用的基准算例可以用**公开的解析解**（简支梁挠度 `5qL⁴/384EI`），
  不用某本规范的内部数据；
- 规范插件的许可证自定，核心只声明接口。

### 四、跨插件的依赖用「指标 id」表达，不用代码依赖

规范插件需要"层间位移角"这类体系指标，但层间位移角只有多高层特化算得出。
如果规范插件直接 import 特化插件，就又变回 N×M 了。

做法：**依赖声明为数据，而不是代码**。

```ts
// 特化插件注册：我能提供什么指标
ctx.structMetrics.register({
  id: 'storey.drift-ratio',
  label: '层间位移角',
  // IR 必需：SolveResult 里的位移是按 dof 下标的扁平数组，
  // 没有结点坐标就无法把位移归到楼层/构件（ADR-0020 之后同步调整，见 §四之一）
  compute(doc, model, result): readonly MetricResult[]
})

// MetricResult = MetricValue | MetricSkip
//   MetricValue { kind:'value';   target; caseName?; value }
//   MetricSkip  { kind:'skipped'; target; caseName?; reason }
// caseName 在值上而不在 target 上：target 是实体身份，工况是观测条件。

// 规范插件声明：我需要什么指标
checks: [{
  id: 'gb-building.5.5.1',
  requiresMetrics: ['storey.drift-ratio'],
  limit: 1 / 550,
  // …
}]
```

编排层在跑验算前做一次**机器可判定的匹配**（与 `checkTypeSupport` 同一模式）：

- 提供者存在 → 正常验算；
- 提供者缺失 → 该项验算标记为**跳过**，并写明「缺少指标提供者 `storey.drift-ratio`，
  请装配 `bio-struct-multistory`」，**不静默通过**。

这一条同时把配套关系变成了可查询的事实：界面能直接告出"你装的是桥梁规范，
但模型是多高层，以下 12 项验算无法执行"。

### 五、项目声明目标规范集，多规范可并存

```ts
interface ProjectDocument {
  // …
  /** 本项目按哪些规范设计。缺插件时降级并如实报告。 */
  readonly codes: readonly string[]      // ['gb-building', 'gb-load']
}
```

多规范并存是**特性不是麻烦**：同一模型挂 GB 与 EN 两套验算，结果是天然的对拍
（与 ADR-0006 的横向核对、ADR-0017 的双求解器对拍同源）。
界面必须标明每条验算结论来自哪套规范，不能合并成一个"通过"。

### 六、验算结果的数据形状

```ts
interface CheckResult {
  readonly checkId: string
  readonly target: { kind: 'member'; id: number } | { kind: 'group'; id: string } | { kind: 'node'; id: number }
  /** 条文号，写进计算书。 */
  readonly provision: string                    // 'GB 50010-2010 6.2.10'
  /** 三态，不是布尔。 */
  readonly verdict: 'pass' | 'fail' | 'skipped'
  /** 利用率 = 效应 / 抗力。skip 时可缺省。 */
  readonly utilization?: number
  /** 计算书要用：公式的符号输入值（可复现）。 */
  readonly inputs?: Readonly<Record<string, number>>
  /** skipped 的原因必须显式。 */
  readonly skipReason?: 'missing-metric' | 'missing-provision' | 'incomplete-model'
  readonly codeId: string
  readonly codeVersion: string
  /** 与哪份分析结果绑定。 */
  readonly inputHash: string
}
```

要点：

- **三态**：`skipped` 不是 `pass`。把"没算"显示成"通过"是这类软件最危险的一类错误。
- **`inputs`**：计算书要能复现公式里的每个数，不能只有结论。
- **`inputHash`**：验算结论与某一次求解绑定，模型一变即失效（同 ADR-0017 的结果层规则）。

### 七、验算插件只读；回写模型的是另一类插件

| 插件类 | 是否改模型 | 是否需确认 |
|---|---|---|
| 规范验算（`-norm-*`） | ❌ 只读 → 产出 `CheckResult[]` | 否（`impact: 'read'`） |
| 配筋（`-rebar-*`） | ✅ 往构件写配筋 | **是**（沿 ADR-0016 的可逆性判据：配筋是 `DerivedValue`，可人工覆盖但应显式） |

把两者分开的理由：验算是**判断**，配筋是**产物**。混在一起，用户会分不清
"这条不通过"和"我已经让它按新截面重配了筋"。

### 八、缺东西时一律「跳过 + 说明」，不静默通过

三类缺失都要显式：

| 缺失 | 处理 |
|---|---|
| 缺指标提供者（没装特化） | `skipped` + `missing-metric` + 建议装哪个插件 |
| 缺条文实现（该规范插件没覆盖这类构件） | `skipped` + `missing-provision` |
| 模型数据不全（没有内力、没有组合） | `skipped` + `incomplete-model` |

汇总界面必须显示「12 项验算：9 通过、1 不通过、2 跳过」，而不是只报失败项。

---

## 理由

**为什么解耦值得？** 因为规范是**最容易变**的那一层：国标换版、地标差异、
海外项目换 EN/AASHTO、桥梁与建筑的限值完全不同。把它钉死在特化插件里，
每次规范变动都要动结构逻辑，那是把最稳的和最变的焊在一起。

**为什么用「指标 id」而不是让规范插件依赖特化插件？**
因为依赖一旦是代码，就是 N×M；是数据，就是 N+M。而且指标缺失时可以精确地
告诉用户"缺哪个插件"，这比运行时报一个 `undefined` 有用得多。

**为什么核心不含条文？** 著作权 + 修订频率，见 ADR-0004。

**为什么 `skipped` 必须单列？** 工程软件的结论会被直接拿去做决定。
"没算"和"通过"在界面上长得一样，是最危险的静默错误。

---

## 被否方案

| 方案 | 否决理由 |
|---|---|
| `checks` 留在特化插件里（ADR-0017 §四 原方案） | 插件数 N×M；规范换版要动结构逻辑 |
| 核心内置一套默认规范 | 条文涉及著作权；且各国/各行业不能用同一套 |
| 规范插件直接 import 特化插件取指标 | 变成代码依赖，N×M 复现 |
| 缺指标时按"无法判断"直接判不通过 | 误报会让用户忽略真正的失败项 |
| 缺指标时跳过并算通过 | 静默误判，最危险 |
| 多规范结论合并成一个总"通过" | 用户无法知道依据哪套规范，计算书不可追溯 |
| 验算与配筋合成一个插件 | "判断"与"产物"混在一起，状态不可解释 |

---

## 后果

**正面**
- 规范可自由换（GB / EN / US / 地标），结构逻辑不动
- 多规范并存天然可对拍
- 缺插件时的缺失是**可查询的事实**，界面能精确提示
- 计算书的每个结论都能追到条文号与输入值

**负面**
- 规范插件要各自维护一套条文实现，工作量按规范数线性增长（这是必然的，不是设计的锅）
- 指标 id 是一层新间接：多高层要"注册指标"，规范要"声明需求"，两边都要写对
- 验算结果的字段较多（provision / inputs / utilization / skipReason），实现成本高于返回布尔

**中立**
- 条文文本不入库，意味着开箱即用的验算能力有限；核心只保证"能接"
- 组合规则也归规范，因此"能生成哪些组合"取决于装了哪个规范插件
- 桥梁规范的疲劳、移动荷载等依赖 IR 扩展，需另走 RFC

---

## 关联

- 取代 [ADR-0017](0017-struct-core-and-specializations.md) §四 中 `checks` 的归属，
  其余决策（三层数据、通用分组、特化插件）不变
- [ADR-0004](0004-license-constraints.md)（许可证红线）· [ADR-0006](0006-vertical-recompute-horizontal-reconciliation.md)（横向核对/对拍）
  · [ADR-0016](0016-llm-as-caller.md)（工具影响面与确认判据）
- [struct-data-inventory.md](../struct-data-inventory.md) §2⑦（验算与配筋的字段）
- 规划背景：[struct-plugins.md](../struct-plugins.md) §3.2（`struct-norm` / `struct-check` 的最初设想）
- 待落地：`bio-struct-analysis` 增加 `CheckSpec` / `CheckResult` / 指标注册表；
  `bio-struct-workbench` 增加验算编排与"跳过原因"汇总
