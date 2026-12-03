# ADR-0017：通用结构核心与特化插件——三层数据与编排

- **状态**：已接受
- **日期**：2026-11-20
- **影响**：`ProjectDocument` 形状、`ctx.structModel` / `ctx.structSolvers` / `ctx.structAnalysis` 三个服务、
  `bio-plugin-struct` 更名、`bio-struct-analysis` 增加特化注册表类型。**IR（`AnalysisModel`）不变**
- **说明**：本文是设计决策。截至本日，`ProjectDocument` 与三个服务**尚未落地**，
  已落地的是契约包 `bio-struct-analysis` 与 femrs 适配层（见文末「关联」）

---

## 背景

结构链条已经能跑通并且算得准：图纸 → 提取构件 → 派生 → femrs → 结果，
悬臂梁对得上解析解 `δ = FL³/3EI`，门式刚架算得出来，结果带完整 provenance。

但要把这套东西做成**通用结构设计**，三件事同时挡在路上：

1. **楼层不是普适概念。** 多高层建筑按楼层组织模型，桥梁按跨与墩组织，
   塔架按节间，光伏按阵列。把 `Storey` 放进通用文档层，
   等于把多高层的行业习惯当成结构设计的普适事实。
2. **截面是字面量而非引用。** `StructMember.section: '300x600'` 让"改一处定义、
   二十根梁一起变"做不到，也就没有 SAP2000/ETABS 那种 `Define`/`Assign` 的语义。
3. **结果与文档没有分界。** 结果不入库、不失效，就会在改了模型之后继续显示——
   这是最危险的一类静默错误，因为用户会拿它去写计算书。

另外两处局部问题：`bio-plugin-struct` 把「图纸提取 + 派生 + 求解」塞在一个插件里，
并直接 `new FemrsSolver`；`STRUCT_SOLVER_SLOT` 声明了却没有任何地方使用——
"求解器可替换"停留在注释里。

---

## 决策

### 一、数据分三层，派生只有一条链

```
① 文档层   ProjectDocument        ← 真相。可存盘、可撤销、可 diff
              │  派生（纯函数 + 规则指纹）
              ▼
② 分析层   AnalysisModel (IR)     ← 可随时重建，不入库
              │  求解（求解器可替换）
              ▼
③ 结果层   AnalysisRun[]          ← 不可变、带 provenance、按 inputHash 绑定
```

**结果不是文档的一部分。** 用 `inputHash` 绑死之后，"这份结果是哪份输入算出来的"
在机器层面可判定，过期就是过期。存盘只有文档；结果可另存缓存，但不进 diff、不进撤销栈。

**纵向重算 ≠ 自动重算。** [ADR-0006](0006-vertical-recompute-horizontal-reconciliation.md)
说的是失效传播：改截面 → 标记 `member:12` 失效 → 传播到 `element:12` → 传播到 `result`
→ 界面把结果区标成"已过期"。**真的算要用户点【运行分析】**。
一次求解可能几百毫秒到几十秒，自动触发会卡界面，也会让"我刚改的算没算"不可解释。

### 二、通用核只含力学普适事实

| 通用（任何结构都有） | 特化（只有某些有） |
|---|---|
| 构件、节点、截面、材料、支座、荷载工况、荷载组合 | 楼层、跨、节间、阵列 |
| 重力、风、地震、温度 | 移动荷载、施工阶段、预张力体系 |

判据：**能不能用它描述一座桥、一座塔、一片光伏**。不能的，就不是通用核的。

### 三、楼层之类的组织轴用「通用分组 + 分组种类注册」表达

核心不定义"楼层"，只定义**分组**：

```ts
interface Group {
  readonly id: string
  readonly kind: string            // 'storey' | 'span' | 'panel' | 'array' | …
  readonly name: string
  readonly parentId?: string       // 层级（阵列 → 支架）
  readonly order?: number          // 排序（楼层按标高、跨按里程）
  readonly attributes: Readonly<Record<string, JsonValue>>   // 特化自己的属性
}
```

`kind` 与 `attributes` 的解释权归**特化插件**，核心只负责存与显示。

**成员归属不存，由特化在查询时算。** 多高层的归属是几何派生的（构件 z 落在层间带内），
存储必然过期：

```ts
interface GroupKindSpec {
  readonly kind: string
  readonly label: string
  readonly attributes: Readonly<Record<string, ValueSpec>>
  /** 成员解析：给定分组与文档，算出属于它的构件。 */
  resolve(group: Group, doc: ProjectDocument): readonly number[]
  /** 新建分组时的自动取值（例如按已有构件标高生成楼层表）。 */
  propose?(doc: ProjectDocument): readonly Group[]
}
```

这套「模型声明需要什么、插件声明懂什么、两者一比」与既有的
`ElementTypeRegistry`（[ADR-0007](0007-engineering-model-vs-analysis-model.md) 的实现）
**完全同构**——复用已验证的模式，不发明新的。

### 四、特化插件是最外圈的并列层，四项能力全可选

```ts
interface StructSpecialization {
  readonly id: string                  // 'multistory'
  readonly label: string               // '多高层'
  readonly groupKinds?: readonly GroupKindSpec[]
  readonly extractor?: (doc: DraftDocument, options: unknown) => ExtractionResult
  readonly loadGenerators?: readonly LoadGeneratorSpec[]
  readonly checks?: readonly CheckSpec[]   // ⚠️ 见下方修订说明
}
```

> **2026-11-20 修订**：`checks` **不属于特化插件**。特化（结构类型）与规范（设计依据）
> 是两个正交维度，绑在一起会变成 N×M 个插件；验算改由独立的规范验算插件提供，
> 特化只提供「体系指标」（层间位移角、跨中挠度…）。
> 见 [ADR-0018](0018-norm-checks-as-plugins.md)。特化能力因此是
> `groupKinds / extractor / loadGenerators` 三项 + 指标注册。

注册进 `ctx.structSpecializations`。多高层、桥梁、塔架、光伏、风电**互相并列**，
由 profile 决定装哪几个——这与 [ADR-0012](0012-discipline-profiles.md) 的装配方式一致。

**实际演进修正（T7c）**：原计划是把 `bio-plugin-struct` 更名为多高层插件，实际分叉成两件事——多高层的**特化能力**（`storey` 分组种类 + 层指标）由新建的 `bio-plugin-struct-multistory` 承担；旧插件的 `derive`/`solve` 已删除，**收窄为图纸提取插件**（包名保留，名字是历史遗留）。它现有的全部配置项
（梁截面、梁标高、柱高、轴网算不算梁）都是多高层建筑假设，留在通用名字下会持续误导。

### 五、项目声明自己需要哪些特化，缺失时诚实降级

```ts
interface ProjectDocument {
  readonly formatVersion: 1
  readonly guid: Guid
  readonly name: string
  readonly units: 'SI'
  /** 本项目用到的特化。 */
  readonly specializations: readonly string[]
  // … 见 struct-data-inventory.md
}
```

打开项目时，若 `specializations` 里有当前 profile 没装的项：
**显式提示**「该项目需要 `bio-plugin-struct-multistory`（多高层）才能完整解析楼层与导荷」，
并允许**只读打开**——让用户能看见数据，而不是打不开或静默丢字段。
与 [ADR-0011](0011-cad-editing-as-base-profession.md) §四的 `recommends` / `degraded` 同一语义。

### 六、截面与材料改为定义引用

```ts
Member { sectionId?: string; materialId?: string }   // 不再是 '300x600' 字面量
```

收益不止"批量改"：后续验算、配筋、出图都需要截面**属性**（`W`、剪切面积、塑性发展系数）
而不只是尺寸，属性只能挂在定义上。

**越晚改越贵**：现在只有两个演示工作区，历史数据几乎为零。

### 七、支座锚在构件端点，留 joint 的扩展位

```ts
type SupportTarget =
  | { readonly kind: 'member-end'; readonly member: number; readonly end: 'i' | 'j' }
  // 将来： | { readonly kind: 'joint'; readonly joint: number }
```

支座在**结点**上（力学），但结点是派生产物、id 随几何变，工程层不能直接引用。
用构件端点做锚，派生时自然落到共享结点上——语义等价于引入 joint 实体，成本低一个量级。

> **v7 更新（2026-12-04，[ADR-0056](0056-struct-document-v7-joints-first.md)）**：预留的
> `{kind:'joint', joint}` 已实现；支座直接锚 joint id，`SupportTarget` / `member-end`
> 已删除。本节保留为 v6 的决策依据。

同一结点被声明了两个不同预设 → **模型检查报冲突**，不静默取其一。

### 八、符号约定固定化，不做可配置

SAP2000 / MIDAS / PKPM 的梁端弯矩正负号与局部轴取向各不相同。
若把约定做成配置项，同一个模型在不同设置下会得出"看起来都正常、结论相反"的结果——
正是最难查的那种。

**固定一套约定 + 文档里存约定版本号**（`conventions: 'bio/v1'`）。
要改就是版本升级 + 数据迁移，不是一个开关。

### 九、派生值可人工覆盖，但必须同时保留自动值

配筋、截面选型这类数据工艺上必须允许设计师手改。直接改会破坏"可重算"这一前提，
所以统一形状：

```ts
interface DerivedValue<T> {
  readonly auto: T
  readonly manual?: T
  readonly overriddenBy?: string      // 谁、何时
}
```

规则：展示 manual 但保留 auto；界面显示"已人工修改（原自动值：…）"；
重新求解**不清除** manual，只更新 auto，并标记"自动值已变，人工值可能已过期"；
计算书里两者都出并注明来源。

### 十、编排归前台工作台，不含 UI；求解器改注册表

| 服务 | 归属 | 职责 | 不做什么 |
|---|---|---|---|
| `ctx.structModel` | `bio-struct-model` | 文档 CRUD + 分组 + 依赖图 + 撤销 + 派生 | 不算、不画、不弹窗 |
| `ctx.structSolvers` | `bio-struct-solver-femrs` 等 | 求解器注册表 + `pick()` | 不持有文档 |
| `ctx.structAnalysis` | `bio-struct-workbench` | 检查 → 派生 → 选求解器 → 求解 → 缓存 | **不含 UI 组件** |
| `extractor`（特化能力，不开独立服务） | 特化插件 | 图纸 → 构件（专业判断） | 不派生、不求解 |

一次"算一遍"的时序：

```
1. 模型检查  structModel.validate()      → issues[]（blocker 就停，可点击定位）
2. 派生      derive(document)            → { ir, fingerprint }
3. 选求解器  structSolvers.pick(ir)      → 按 supportedTypes 匹配，不匹配显式失败
4. 求解      solver.solve(ir)            → SolveResult
5. 缓存      results.put({ inputHash, provenance, … })
6. 通知      emit('struct/result-changed')
```

**编排服务里不能有 UI。** 这样同一段逻辑能被界面、CLI 与工具表（
[ADR-0016](0016-llm-as-caller.md)）三处复用。

求解器用**注册表**而不是单槽位。理由不是"将来可能换"，而是 BiO 的真实价值场景：
**对拍**——同一模型用 femrs 与另一个实现（简化法、手算模块）各算一遍，
横向比差异。这正是 ADR-0006 的核对精神，单槽位做不到。

---

## 理由

**为什么把"楼层"从核心拿掉值得付出一个 `Group` 抽象？**
因为反过来的代价更大：楼层进核心之后，桥梁插件要加"跨"，塔架插件要加"节间"，
每一次都改通用文档结构，最后通用核变成"所有特化概念的并集"，谁也不敢动。
`Group` 是一个小抽象换一个稳定的核。

**为什么分组放核心、而不是让特化自己存 `extensions`？**
因为**通用界面要能显示那棵树**。装不装特化，"模型树里有分组"这件事应当一致；
不装时如实显示"3 个分组，本 profile 不认识 `storey`，无法解析成员"，
而不是整块消失。

**为什么结果不入文档？**
因为结果过期后仍然"看起来有效"。工程软件里，一个被误信的旧结果比一个报错危险得多。

**为什么符号约定不配置？**
可配置的符号约定让计算书无法复现。工程可追溯性的前提是约定稳定。

---

## 被否方案

| 方案 | 否决理由 |
|---|---|
| `Storey` 进通用文档层 | 把多高层的行业习惯当成普适事实；桥梁/塔架/光伏无法表达 |
| 特化插件各自存 `extensions`，核心不认识分组 | 通用模型树拼不起来，同一个界面元素要各自实现 |
| 引入 `joint` 实体作为一等公民 | SAP2000/ETABS 的做法，正规但要重写构件结构与 CAD 提取；先用构件端点，留扩展位 |
| 求解器单槽位（`STRUCT_SOLVER_SLOT`） | 无法对拍；"可替换"停留在注释里 |
| 结果存进文档 | 旧结果会被误信；且进 undo 栈后撤销会"恢复旧结果"，那是幻觉 |
| 符号/局部轴约定做成配置项 | 计算书无法复现 |
| 改模型后自动重算 | 卡界面；"算没算"不可解释 |
| 楼层归属存进构件（`member.storeyId`） | 几何一变即过期，且与"层可以重新划分"冲突 |
| 把 IFC 当存储 | 已有 [ADR-0003](0003-ifc-as-exchange-view.md)：IFC 是投影不是真相 |

---

## 后果

**正面**
- 通用核稳定：新增一类特化不触碰核心数据结构
- 结果可信：过期即失效，有哈希可核对
- 截面/材料引用化后，"批量改"与"验算/配筋所需属性"同时解锁
- 编排不含 UI，界面 / CLI / 工具表三处复用同一段逻辑
- 双求解器对拍成为可能（注册表）

**负面**
- 插件数增加（workbench + 每个特化一个），装配与文档成本上升
- `Group` 是一层间接：查"这根梁在几层"要走 `resolve()`，不能直接读字段
- 特化缺失时是降级而非失败，用户可能忽略提示

**中立**
- `ProjectDocument` 目前只是设计，落地前仍以 `StructModel` 为准
- IR 暂不改（工况仍按 name 索引）；**一旦开始存历史结果或生成计算书**，
  结果里需同时带 `caseId` 与 `caseName` 快照
- 移动荷载、施工阶段、影响线属于桥梁特化的 IR 扩展，届时需 RFC

---

## 关联

- [ADR-0001](0001-federated-discipline-models.md)（组合式模型）· [ADR-0003](0003-ifc-as-exchange-view.md)（IFC 是投影）
  · [ADR-0018](0018-norm-checks-as-plugins.md)（规范验算作为独立插件——修订本文 §四）
  · [ADR-0006](0006-vertical-recompute-horizontal-reconciliation.md)（纵向重算）
  · [ADR-0007](0007-engineering-model-vs-analysis-model.md)（工程模型 vs 分析模型）
  · [ADR-0011](0011-cad-editing-as-base-profession.md)（CAD 是基础专业 / `recommends` 降级）
  · [ADR-0012](0012-discipline-profiles.md)（profile）· [ADR-0016](0016-llm-as-caller.md)（LLM 是调用方）
- 字段级清单：[struct-data-inventory.md](../struct-data-inventory.md)
- 已落地：`packages/bio-struct-analysis`（IR + `ElementTypeRegistry` + `validateAnalysisModel`）、
  `packages/bio-struct-model`（`StructModelStore` + 派生 + 依赖图 + 撤销）、
  `packages/bio-struct-solver-femrs`（`frame3d` 适配 + provenance）、
  `packages/bio-struct-from-draft`（图纸提取）
- 待落地：`ProjectDocument` 与校验器、`ctx.structModel` / `ctx.structSolvers` / `ctx.structAnalysis`、
  `bio-plugin-struct-workbench`、`bio-plugin-struct-multistory`（由 `bio-plugin-struct` 改写）、特化注册表类型
- 已落地：`ProjectDocument` 与校验器、`ctx.structAnalysis` 与三个注册表、
  `bio-plugin-struct-workbench`、`bio-plugin-struct-multistory`（`storey` 分组种类 + 层指标）
- 规划背景：[struct-plugins.md](../struct-plugins.md) · [struct-model-layers.md](../struct-model-layers.md)
