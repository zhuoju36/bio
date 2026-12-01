# @building-in-one/bio-plugin-struct

结构专业的**图纸提取**插件。

> **名字是历史遗留，职责是提取。**
>
> [ADR-0017 §四](../../docs/adr/0017-struct-core-and-specializations.md) 原计划把
> `bio-plugin-struct` 更名为 `bio-plugin-struct-multistory`。实际演进中，
> "多高层"的**特化能力**（`storey` 分组种类 + 层指标）由新建的
> `bio-plugin-struct-multistory` 承担；旧插件里真正独有、且不属于任何特化的
> 东西只剩**图纸提取**。改名的连带（包名、profile 清单、设置持久化、客户端 id）
> 与收益不成比例，所以名字保留、职责收窄为本文所述。

## 职责

把 Draft 图元按规则转成构件定义：

```
DraftDocument ──extract()──▶ ExtractionResult{ members, used, skipped, notes }
                        └──▶ definitions{ sections, materials }（配置生成，供构件引用）
```

按 [ADR-0011 §七](../../docs/adr/0011-cad-editing-as-base-profession.md)，
**提取规则属于专业**：平台只给"遍历图纸、按图层查询"的机制，
"梁图层上的线是梁"是结构专业的判断。

按 [ADR-0017 §六](../../docs/adr/0017-struct-core-and-specializations.md)，
配置里的截面以"毫米记号"输入（如 `300x600`），插件在加载时把它解析成
`SectionDef`（`params` 存**米**）；提取出的构件只带 `sectionId` / `materialId` 引用。

## 不做什么

| 能力 | 归属 |
|---|---|
| 派生分析模型（`(doc) => IR`） | `@building-in-one/bio-struct-model` 的 `StructModelStore.derive()` |
| 检查 → 派生 → 选求解器 → 求解 → 缓存 | `@building-in-one/bio-plugin-struct-workbench` 的 `ctx.structAnalysis` |
| 楼层分组 / 层指标（多高层特化） | `@building-in-one/bio-plugin-struct-multistory` |

`derive` / `solve` **曾经**挂在 `ctx.struct` 上（仅为兼容旧调用方保留），
已在 T7c 删除。若某处仍在调用它们，那是漏改的旧路径，应改为上表的入口。

## 服务面

`ctx.struct`（`StructService`）只有：

- `extract(document, { firstId? })`：从图纸提取构件。`firstId` 默认 4
  （1–3 留给插件生成的截面/材料定义），并进已有文档时用文档的 `nextId` 续号；
- `definitions`：本插件配置生成的 `SectionDef` / `MaterialDef`；
- `rules`：当前生效的提取规则（供界面展示与调试）。

## 装配

它通过 `recommends: ['bio-plugin-cad']` **软依赖** CAD 基础插件：装了就能从图纸
提取构件，没装也能手工建模（ADR-0011 §四）。提取本身不需要任何 wasm 内核——
求解内核归 `@building-in-one/bio-struct-solver-femrs`。

客户端面板（`client/`：视口）保留。原「构件与截面」面板已按用户裁决移除——
右栏「属性」段只保留工作台属性面板，组内一个面板就不会出现段标题下拉。
改截面的旧入口随该面板一起消失；截面定义仍可从「定义库」对话框编辑。

原先的「求解结果」面板已移除（工作台的「结果」面板覆盖了展示）。它独有的
**整体平衡校核**没有丢：改为 `results.sections` 区域贡献（`client/balance-section.js`），
挂在工作台结果面板里；**溯源**（求解器版本 / 耗时 / 输入哈希）在状态栏。
