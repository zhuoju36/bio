# ADR-0019：材料与截面库是可插拔插件——导入即快照

- **状态**：已接受
- **日期**：2026-11-20
- **影响**：材料/截面的**来源**；`MaterialDef.origin` 与 `FrameSectionDef.origin`（P7.8 后截面库只产出框架截面，见 ADR-0045）；
  新增 `ctx.structMaterialLibs` / `ctx.structSectionLibs` 注册表；演进 ADR-0017 §六
- **说明**：设计决策，尚无实现。库插件本身是后续工作

---

## 背景

[ADR-0017](0017-struct-core-and-specializations.md) §六 把截面与材料改成**定义引用**
（`Member.sectionId / materialId`），但没有回答一个更实际的问题：**这些定义从哪来？**

现状是反面教材：`ELASTIC_MODULUS` 硬编码在 `bio-plugin-struct/src/index.ts` 里，
总共 4 个混凝土牌号（C30–C45），钢材一个都没有。后果：

- 换一套材料（Q355、C60、钢绞线）要**改代码重新发版**；
- 工字钢、H 型钢、圆管的规格表有几百条，不可能手填；
- 材料选择进了插件配置，**一个进程全局一份**，一个项目里不能同时有 C30 与 C60。

同时，上一轮已经裁定「材料参数与规范解耦」：`MaterialDef` 只含物理量
（`E / ν / ρ / αT`），强度由规范验算插件在验算时提供。这为"材料库只放物理量"铺平了路。

---

## 决策

### 一、材料库与截面库是**独立插件**，按需加载

```
bio-struct-material-lib-gb        GB 常用材料（C30–C50、Q235–Q420、钢绞线）
bio-struct-material-lib-en        EN 材料
bio-struct-section-lib-steel      国标型钢规格表（H 型钢、工字钢、角钢、圆管）
bio-struct-section-lib-project    项目自建库（读取项目目录下的库文件）
```

装不装由 profile 决定；**不装也能手填材料与截面**，只是没有"从库里选"的便利。

库插件只提供**数据与查询**，不写文档、不碰编辑栈：

```ts
interface MaterialLibrary {
  readonly id: string                  // 'gb-basic'
  readonly version: string             // '2024-11'，写进 origin
  readonly label: string
  list(): readonly MaterialLibraryEntry[]
  get(entryId: string): MaterialLibraryEntry | undefined
}

interface MaterialLibraryEntry {
  readonly entryId: string             // 'C30'
  readonly name: string                // 显示名，允许与 entryId 不同
  readonly kind: MaterialKind
  /** 只有物理量——与规范无关（见 ADR-0017 的裁定）。 */
  readonly E: number
  readonly nu?: number
  readonly density?: number
  readonly alphaT?: number
  readonly tags?: readonly string[]    // 分类/筛选用（'混凝土' 'C30' …）
}
```

截面库同构：`SectionLibraryEntry { entryId, name, shape, params, tags? }`，
`params` 与 `FrameSectionDef` 同形（单位米，UI 显示 mm）。
（P7.8 起截面库只产出**框架截面** `frameSections`，面截面没有形状/特性、不参与库导入——见 ADR-0045。）

### 二、导入即快照，不是引用

从库选一条 → **物理量完整写入文档**的 `MaterialDef` / `FrameSectionDef`，并记下来源：

```ts
type MaterialOrigin =
  | { readonly kind: 'manual'; readonly note?: string }
  | { readonly kind: 'library'; readonly libraryId: string; readonly libraryVersion: string; readonly entryId: string }
```

这是本 ADR 最核心的一条。代价是库条目变了、项目里的数不会跟着变——**这正是要的**：

- 项目要能**独立存盘**，几年后打开还是同样的数；
- 库升级（修正了某个牌号的 `E`）不该静默改变已完成的计算；
- 计算书的可复现性建立在"文档冻结了输入"之上。

如果反过来做引用式（文档只存 `libraryId + entryId`），项目在没装那个库插件的
环境里就打不开、或者只能只读——库从"编辑时的便利"变成了"运行时的依赖"，
这是不能接受的。

### 三、导入动作归 workbench，走撤销栈

库插件只提供数据；"导入"是一次**文档编辑**，由编排层/界面执行，经过
`CommandStack`，可撤销、可审计。

去重规则：

| 情况 | 处理 |
|---|---|
| 同 `libraryId + entryId` 已存在且物理量一致 | 复用已有定义，不产生重复条目 |
| 同 `libraryId + entryId` 已存在但物理量被手工改过 | 报 `warning`「该材料来自库，但已被手工修改」，首次用时提示是否覆盖 |

### 四、库条目与规范无关；库插件与规范插件是两回事

- **材料库**：只放物理量（`E / ν / ρ / αT`）——物理量在 GB 与 EN 下是同一批数。
- **规范插件**：自带"牌号 → 强度"的表（`C30 → fck/fcd`、`Q355 + 板厚 → fy`）。
  那是条文数据，必须随规范走，不属于材料库。

两者靠**名字**衔接：`C30`（GB）与 `C30/37`（EN）不是同一个东西，
若规范插件遇到不认识的名字，按 [ADR-0018](0018-norm-checks-as-plugins.md) 报
`skipped`（`missing-provision`），**不猜映射**。

### 五、不装库插件时的降级

| 场景 | 行为 |
|---|---|
| 没装任何材料库 | "从库选择"入口隐藏；手填材料照常；提示「未装配材料库，可手工输入 E / ν / ρ」 |
| 打开的项目 `origin.kind === 'library'` 但库没装 | **不影响打开与计算**（物理量已在文档里）；只在 UI 标注「来源库未装配，无法校验是否最新」 |

这就是"导入即快照"换来的好处：**缺插件不影响可算性**。

---

## 理由

**为什么把库做成插件而不是内置数据？**

1. 材料与截面是**行业资产**，不属于平台：国标型钢表、EN 材料、厂商库、院内标准各不相同；
2. 更新频繁（型钢表随标准换版），内置意味着发版；
3. 用户需要**自建库**（企业标准截面），内置数据无法满足；
4. 与已有的插件哲学一致：核心给机制、内容归插件（同 ADR-0011 的提取规则、ADR-0018 的条文）。

**为什么"导入即快照"而不是引用？** 见 §二：库不该成为运行时的依赖，项目必须能独立存盘。

**为什么库插件不写文档？** 写文档意味着库插件要拿到编辑栈与撤销语义，插件边界就破了。
库只回答"有什么"，"选哪个并写进项目"是编排层的事。

---

## 被否方案

| 方案 | 否决理由 |
|---|---|
| 库内置在数据层/核心 | 改材料要发版；无法容纳企业库与厂商库 |
| 文档只存库引用（`libraryId + entryId`） | 项目变成"离开插件打不开"；库升级会静默改变历史计算 |
| 库插件直接写文档 | 插件耦合编辑栈与撤销语义，边界破坏 |
| 库条目里带强度 | 与"材料与规范解耦"的裁定冲突；同一 `C30` 在 GB/EN 下强度不同 |
| 把库塞进现有 `bio-plugin-struct` 的配置 | 现状即此，已被证明不可用（4 个牌号、全局一份） |

---

## 后果

**正面**
- 材料/截面的内容可独立演进，核心与结构插件不再因"加一个牌号"发版
- 项目独立存盘，缺插件也能算（物理量已快照）
- 型钢这类几百条的规格表终于可以引入
- 同一项目可并存 GB 与 EN 两套材料（库并列），为规范对拍提供输入

**负面**
- 多一类插件要维护与测试；库条目的**质量控制**（数对不对）落在库作者身上
- `origin` 是一层新字段，导入/去重/提示三处都要处理
- 库升级后，用户不会自动获得修正——需要在 UI 上提供"发现更新/一键对齐"，否则修了也不生效

**中立**
- 库的**格式**（JSON / YAML / 数据库）未定，属于实现选择
- 型钢截面的**形状枚举**要扩充（H / 工字 / 角 / 槽 / 圆管 / 方管），现在只有 `rect` 等少数
- 组合截面（钢管混凝土、型钢混凝土）暂不进库：它需要"多种材料 + 截面分块"，是另一个实体

---

## 关联

- 演进 [ADR-0017](0017-struct-core-and-specializations.md) §六（定义引用化：补上"定义从哪来"）
- [ADR-0018](0018-norm-checks-as-plugins.md)（强度归规范插件；材料名不认识时 `skipped`）
- [ADR-0011](0011-cad-editing-as-base-profession.md)（"内容归插件、核心给机制"的同一思路）
- [struct-data-inventory.md](../struct-data-inventory.md) §2②（材料与截面的字段清单）
- 待落地：`MaterialDef.origin` / `FrameSectionDef.origin`、`ctx.structMaterialLibs` /
  `ctx.structSectionLibs` 注册表、workbench 的"从库导入"命令、至少一个内置库插件
