# 结构专业插件规划

> 状态：**v0.1 草案**（2026-11-18）
>
> ⚠️ **2026-11-20 修订**：本文第 3 节的插件清单与依赖图已被
> [ADR-0017](adr/0017-struct-core-and-specializations.md) 取代——
> 结构核心与特化（多高层/桥梁/塔架/光伏）分层，`bio-plugin-struct` 更名为
> `bio-struct-multistory`，新增 `bio-struct-workbench` 承担编排。
> 本文保留作为规划背景，**实现以 ADR-0017 与
> [struct-data-inventory.md](struct-data-inventory.md) 为准**。
> 依据：[ADR-0001](adr/0001-federated-discipline-models.md)（联邦式专业模型）、
> [ADR-0006](adr/0006-vertical-recompute-horizontal-reconciliation.md)（纵向重算、横向核对）
> 配套：[struct-model-layers.md](struct-model-layers.md)（工程模型 vs 分析模型）· [ARCHITECTURE.md](ARCHITECTURE.md) · [coordination-spi.md](coordination-spi.md)

---

## 0. 一句话

结构专业需要的不只是"一个结构模型插件"，而是**一条由契约串起来的链**：
**分析模型 IR 是枢纽**，模型、求解、验算、配筋、出图都挂在它上面。

---

## 1. 从工作流反推

结构设计的实际流程：

```
轴网/标高 → 构件（柱梁板基础）→ 材料/截面 → 荷载取值 → 分析模型
    → 求解 → 逐条验算 → 配筋 → 出图 → 计算书
                    ↑                              ↓
              与建筑/机电核对矛盾  ←── 横向只核对，不联动
```

每一段对应什么插件、归谁，取决于一条判据：

> **核心的边界**：需要知道"专业"的东西属于插件；只提供机制的东西属于核心。

---

## 2. 契约包（不是插件）

### `@building-in-one/bio-struct-analysis` —— 分析模型 IR

**这是整个结构域最重要的一个契约。** 没有它，模型插件与求解器插件会互相绑死：
换个求解器就要改模型，或每个求解器配一个模型。

```ts
interface AnalysisModel {
  readonly nodes: readonly AnalysisNode[]         // id, 坐标, 自由度
  readonly elements: readonly AnalysisElement[]   // id, 类型, 结点连接, 材料, 截面
  readonly restraints: readonly Restraint[]       // 结点, 自由度掩码
  readonly loadCases: readonly LoadCase[]         // 工况名 + 荷载条目
  readonly combos: readonly LoadCombination[]     // 组合名 + 各工况系数
}
```

**单元类型注册表**（关键扩展点）：

- 模型插件**不硬编码**单元类型，只声明"我用了哪些单元类型"；
- 求解器插件声明"我支持哪些单元类型"；
- 求解前检查 `模型所需 ⊆ 求解器支持`，不匹配就**显式失败**，
  而不是让求解器悄悄按错误的单元算。

这条检查的价值：换求解器（femrs → YJK → 自研）时，
"这个模型能不能用那个求解器算"变成一个**机器可判定**的问题。

> **IR 不进 IFC。** 自由度、单元类型、收敛准则在 BIM 中没有对应物。
> 结构模型的 BIM 侧只是"构件 + 截面 + 材料 + 空间归属"（见 §5）。

---

## 3. 插件清单

### 3.1 核心发布的参考实现

| 插件 | 层次 | 职责 | 提供 | 依赖 |
|---|---|---|---|---|
| `struct-model` | L2 | 结构模型：构件、轴网/标高引用、材料引用、荷载工况与组合、**派生分析模型 IR**、纵向依赖图、撤销栈 | `ctx.struct`（模型 + 查询） | `struct/analysis`、`ctx.spatial`、`ctx.material` |
| `struct-solver-femrs` | L3 | 求解器实现：把 IR 映射到 femrs，worker 内跑 WASM | `ctx.solver` | `struct/analysis`、`femrs`（WASM） |
| `struct-ifc` | L1x | 结构专业在 IFC 上的投影：IDS + 投影器 + 校验 | `struct` profile | `struct-model`、`bio-core` |

`struct-model` 的内部要点：

- 纵向依赖图用 core 的 `DependencyGraph`：
  `截面 → 单元刚度 → 荷载 → 求解结果`；
- 撤销用 core 的 `CommandStack`；
- 构件类型**可注册扩展**（预应力、型钢、组合结构由别的插件加）。

### 3.2 用户自行开发

| 插件 | 职责 | 依赖 |
|---|---|---|
| `struct-norm` | **规范条文库**（GB 50010/50009 等）——涉及著作权，核心不含任何条文 | `ctx.norm`（核心 SPI） |
| `struct-load` | 风荷载、雪荷载、地震作用（GB 50009 的具体取值） | `ctx.norm` |
| `struct-check` | 逐条验算：承载力、挠度、裂缝、刚度比、周期、构造 | `ctx.struct`、`ctx.norm` |
| `struct-rebar` | 自动配筋 + 构造详图 | `ctx.struct`、`ctx.norm` |
| `struct-draw` | 结构平面图、剖面、配筋图；各院出图规范不同 | `ctx.struct`、`ctx.render2d` |
| `struct-foundation` | 地基基础（GB 50007） | `ctx.struct`、`ctx.solver` |
| `struct-seismic` | 抗震验算、时程分析 | `ctx.struct`、`ctx.solver` |

### 3.3 横向核对（结构 ↔ 建筑 / 机电）

**核对规则本身也是插件**，由协调层装载：

| 规则 | 检查内容 |
|---|---|
| `struct.arch.column-alignment` | 结构柱与建筑柱/墙的位置是否对得上 |
| `struct.arch.level-match` | 结构楼层标高与建筑楼板标高是否一致 |
| `struct.arch.opening` | 建筑开洞处结构是否有对应构造 |
| `struct.mep.clearance` | 机电管线与梁底/楼板底面的净高 |

> 这些规则**只报矛盾，不联动重算**——横向没有依赖边，
> 改了结构不会自动改建筑，改了建筑也不会自动改结构。
> 详见 [ADR-0006](adr/0006-vertical-recompute-horizontal-reconciliation.md)。

---

## 4. 插件依赖图

```
                    ┌─────────────────────────┐
                    │ struct/analysis (契约包) │  ← 结构域的枢纽
                    └───────────┬─────────────┘
                                │
              ┌─────────────────┼──────────────────┐
              │                 │                  │
      ┌───────▼──────┐  ┌───────▼───────┐  ┌───────▼──────┐
      │ struct-model │  │struct-solver  │  │ struct-ifc   │
      │  (L2 模型)   │  │  -femrs (L3)  │  │ (L1x 投影)   │
      └───────┬──────┘  └───────────────┘  └──────────────┘
              │  提供 ctx.struct
   ┌──────────┼──────────┬───────────┐
   │          │          │           │
┌──▼───┐  ┌───▼────┐ ┌──▼─────┐ ┌───▼──────┐
│struct│  │struct- │ │struct- │ │ struct-   │
│ load │  │ check  │ │ rebar  │ │  draw     │
└──┬───┘  └───┬────┘ └──┬─────┘ └───┬──────┘
   │          │         │           │
   └──────────┴────┬────┴───────────┘
                   │ 依赖
            ┌──────▼───────┐
            │  ctx.norm    │ ← 核心只定义 SPI；条文实现是用户插件
            └──────────────┘
```

横向（核对规则）独立于上面的链，由协调层装载。

---

## 5. 结构模型的 IFC 侧边界

结构模型 → IFC 是**有损投影**，只导出 BIM 能表达的部分：

| 结构模型的内容 | IFC 侧 | 说明 |
|---|---|---|
| 柱 / 梁 / 板 / 基础 | `IfcColumn` / `IfcBeam` / `IfcSlab` / `IfcFooting` | 有对应物 |
| 截面、材料、空间归属 | 原生属性 | 有对应物 |
| 构件的结构分析属性 | `PSet_Platform_Structural` | 平台扩展属性集 |
| 结点 / 单元 / 自由度 / 约束 | **无** | 留在专业模型内 |
| 荷载工况 / 组合 / 收敛准则 | **无** | 留在专业模型内 |

> **求解语义不进 IFC。** 这不是缺陷，是 BIM 表达能力的边界（[ADR-0003](adr/0003-ifc-as-exchange-view.md)）。

---

## 6. 核心提供哪些跨专业 SPI

结构插件会用到这些。**SPI 在核心，实现在核心或用户侧**：

| SPI | 核心给什么 | 用户给什么 |
|---|---|---|
| `ctx.norm` | 检索接口 + 条文类型（编号/版本/正文/引用） | **条文库实现**（涉及著作权） |
| `ctx.render2d` / `ctx.render3d` | 渲染接口 + 参考实现 | 各院出图规范、图层、字体 |
| `ctx.agent` | 工具编排骨架 + 来源标记 | 规范问答、计算书生成 |
| `ctx.solver` | 求解接口 + 结果契约（含 provenance） | 其它求解器实现 |

---

## 7. 建议的落地顺序

| 阶段 | 内容 | 可见成果 |
|---|---|---|
| **P2-b** | `struct/analysis` 契约包（IR + 单元类型注册表） | ✅ 已落地：`@building-in-one/bio-struct-analysis` |
| **P2-c** | `struct-model` 最小实现（构件 → IR 派生、依赖图 + 撤销） | ✅ `@building-in-one/bio-struct-model` |
| **P2-d** | `struct-solver-femrs`（provenance + 逐工况/组合） | ✅ `@building-in-one/bio-struct-solver-femrs`，悬臂梁真机对拍通过 |
| **P3** | `struct-ifc`（IDS + 投影器 + CI 校验） | 能导出 IFC |
| **P4** | 一个横向核对规则（结构 ↔ 建筑） | **能报矛盾** |
| 后续 | `struct-load` / `check` / `rebar` / `draw`（用户侧） | 完整专业能力 |

**P2-d 的验收建议**：门式刚架算完，位移与手算/解析解比对，
且结果对象带完整 provenance。**femrs 已有 7 个解析基准与 3 个整体平衡检查，
平台侧不应重新发明验证方法**——直接复用。

---

## 8. 待决问题

| # | 问题 | 影响 |
|---|---|---|
| S1 | 契约包要不要 TypeScript + JSON Schema 双份？ | **已决**：先只给 TS 类型 + 运行时校验器（校验器本身即可执行规格，且能校验引用完整性）；出现非 TS 消费者时再生成 |
| S2 | 单元类型注册表放契约包还是放模型插件？ | **已决**：放契约包——模型与求解器都要用它 |
| S3 | `ctx.solver` 的 provenance 字段清单 | 需与 femrs 的 provenance 思路对齐 |
| S4 | 平台依赖 femrs 的方式？ | **已决**：不走 npm 依赖，由调用方注入加载函数（`createNodeLoader({ modulePath })`）；femrs 发布后再换成 `import('femrs')` |
| S5 | femrs 的批量接口（`setNodes`/`setElements`）何时补 | 决定大模型可行性 |
