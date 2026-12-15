# IFC profile 指南

> 对应实现：`packages/bio-core/src/profile.ts`
> 状态：**v0.1 草案**

---

## 0. 核心命题

**"专业模型 → IFC" 是有损投影，不是等值转换。**

这一条必须先立住，否则后面所有设计都会跑偏。

结构专业模型里的这些东西，在 BIM 中**根本没有对应物**：

```
结点编号 · 单元类型 · 自由度映射 · 刚度矩阵 · 约束（固结/铰/弹簧）
荷载工况 · 荷载组合 · 收敛准则 · 残差历史 · 求解器版本
```

反过来，建筑专业模型里的"墙体厚度、抹灰层、窗洞型材"，结构模型不需要。

所以：**导出是投影，导入是受限子集的还原。**
任何"完整无损转换"的承诺都是假的，必须在文档里写明损失了什么。

---

## 1. 什么是 profile

profile **不是格式**，而是"这个专业用 BIM 的哪一部分"的声明。它由三件东西构成：

```
┌─ ProfileDescriptor ─────────────────────────────┐
│  id          'struct'                            │
│  discipline  'struct'                            │
│  ids         'schemas/ids/struct.ids'   ← ① 声明 │
│  ifcSchema   'IFC4'                              │
│  version     '1.0.0'                             │
└──────────────────────────────────────────────────┘
       ② 投影规则（Exporter / Importer 实现）
       ③ 校验器（ProfileValidator，部署方注入）
```

### ① IDS —— 现成的标准，不用自己发明

**IDS（Information Delivery Specification，ISO 21912-2）** 是 buildingSMART 的正式标准，
用 XML 定义"某个用途下必须有哪些类、哪些属性"。

对 BiO 而言，它的价值在于把"这个专业用 BIM 的哪一部分"从**口头约定**变成
**可被机器校验的声明**。

> 参考：[buildingSMART IDS](https://www.buildingsmart.es/bim/openbim/ids/)

### ② 投影规则 —— 核心定义 SPI，专业实现

### ③ 校验器 —— 核心只定义契约，不内置算法

IDS 解析与校验需要外部工具链（如 IfcOpenShell 的 IfcTester，`python -m ifctester`）。
核心不内置它，因为那会引入一个重量级原生依赖。核心只定义：

```ts
type ProfileValidator = (ifc: Uint8Array, profile: ProfileDescriptor) => ValidationReport
```

部署方注入实现。**注入缺失时，校验必须显式失败**（返回 `ok: false` 并说明原因），
而不是"看起来通过了"。

---

## 2. 三个可自动判定的动作

| 动作 | 判据 | CI |
|---|---|---|
| **导出** | 投影器执行，产出 IFC + 统计（导出数、丢弃数、警告） | ✅ |
| **校验** | 用本专业 IDS 校验导出的 IFC | ✅ |
| **导入** | 只还原 IDS 声明的子集，其余丢弃并**告警** | ✅ |

丢弃统计（`ExportResult.stats.dropped`）不是可有可无的诊断信息，
它是**专业边界的显式声明**：读者能立刻知道"这 137 个构件没有进 BIM"。

---

## 3. 导出流程

```
专业模型（结构）
   │
   │  ① 逐元素问："这个元素在 BIM 里有对应物吗？"
   │     - 梁/柱/板/基础 → IfcBeam / IfcColumn / IfcSlab / IfcFooting
   │     - 结点、单元、DOF、约束、荷载工况 → 无对应物 → 丢弃 + 计入 dropped
   │
   │  ② 保留 BIM 侧属性（截面、材质、空间归属）
   │
   │  ③ 平台扩展写入 IfcPropertySet（可选）
   │     PSet_Platform_GeometryRef → 渲染网格引用（复杂构件）
   │
   ▼
IFC4 文件（+ PSet_Platform_ProfileRef 标记所用 profile）
```

### 3.1 扩展属性集

平台扩展**只使用 IFC 原生机制**——`IfcPropertySet` + `IfcRelDefinesByProperties`。
**绝不新增 IFC 实体类型**：那会破坏互操作性，第三方工具将无法读取平台产出的文件。

| 属性集 | 用途 | 必需性 |
|---|---|---|
| `PSet_Platform_ProfileRef` | 标记所用 profile 与版本 | 必需 |
| `PSet_Platform_GeometryRef` | 渲染网格引用 + 生成器版本 | 可选 |
| `PSet_Platform_Structural` | 构件的结构分析属性 | 可选（专业相关） |

> `PSet_Platform_GeometryRef.Generator` 字段是**关键**：
> 几何是派生产物，必须记录生成器版本，否则参数变更后无法判断已有网格是否过期。
> 这与 `femrs` 的 provenance 思路同源。

### 3.2 为什么"带扩展属性集的 IFC"仍然是好 IFC

因为第三方工具会**忽略**它们。`IfcPropertySet` 是 IFC 标准的一部分，
不认识它的工具会照常读懂几何与空间结构。

被否决的替代方案：

| 替代方案 | 否决理由 |
|---|---|
| 新增 IFC 实体类型（如 `IfcBioBeam`） | 破坏互操作，第三方读不了 → 生态归零 |
| 用 IFC4 原生结构分析实体（`IfcStructuralMember` 等） | 现实中几乎无人使用；Revit 导出的是 `IfcBuildingElementProxy` + 属性集 |
| 不写扩展，全靠几何 | BIM 侧无法承载任何分析语义，协调与校核失去依据 |

---

## 4. IDS 的写法

一个 IDS 文档声明"结构交换视图"需要什么：

```xml
<?xml version="1.0" encoding="UTF-8"?>
<ids xmlns="http://www.buildingsmart-tech.org/IDS/1.0">
  <publication date="2026-11-18" name="BiO 结构交换视图" version="1.0.0"/>

  <context name="结构模型 → IFC 交换视图"/>

  <classification name="bio" business="bio" phase="交换"/>

  <entities>
    <entity name="IfcBeam"         applicable="required"/>
    <entity name="IfcColumn"       applicable="required"/>
    <entity name="IfcSlab"         applicable="required"/>
    <entity name="IfcFooting"      applicable="optional"/>
    <entity name="IfcBuildingStorey" applicable="required"/>
  </entities>

  <properties>
    <property name="Pset_Platform_Structural.BeamDepth"    applicable="optional"/>
    <property name="Pset_Platform_Structural.MaterialGrade" applicable="required"/>
    <property name="PSet_Common.Owner"                       applicable="optional"/>
  </properties>
</ids>
```

`applicable` 的取值：

| 值 | 含义 | 校验行为 |
|---|---|---|
| `required` | 必须出现 | 缺失 → **校验失败** |
| `optional` | 可出现 | 缺失 → 通过 |
| `recommended` | 建议出现 | 缺失 → 警告 |

### 4.1 校验结果分级

| 级别 | 处理 |
|---|---|
| `required` 缺失 | **失败**（CI 红） |
| `recommended` 缺失 | 警告（CI 黄） |
| 出现 IDS 未声明的类/属性 | 警告，不失败——允许前向兼容 |

> "未声明内容不失败"是**刻意的**：IDS 会演进，平台必须能读取**未来版本**写出的文件，
> 而不是把文件判死。这与"显式失败优先于静默降级"原则不冲突——
> 降级发生在**校验**环节（我们如实报告"有未声明内容"），
> 而不是发生在**读取**环节（我们如实丢弃并告警）。

---

## 5. 导入流程

```
IFC 文件
   │
   │  ① 读 IDS，只认声明过的类与属性
   │  ② 未声明 → 丢弃 + 计入 warnings（不是静默丢弃）
   │  ③ 还原为专业模型元素
   ▼
专业模型
```

导入是**有损的**（这是设计选择，不是缺陷）：

| 为什么不完整还原 |
|---|
| IFC 的属性集无类型，语义靠约定，无法可靠反推 |
| IFC 不含求解语义，还原它需要额外的约定与假设 |
| 完整还原需要平台语义作为映射目标——那是**另一个专业模型**，不是 IFC |

> 一句话：**IFC → 专业模型 是受限还原，不是往返无损。**
> 需要无损的场景（内部编辑、增量重算）用专业模型自己的格式，不走 IFC。

---

## 6. CI 集成

profile 校验天然适合进 CI：

```bash
# 导出结构交换视图
bio export --profile struct --in disciplines/struct/model.json --out export/ifc/model.ifc

# 用本专业 IDS 校验
bio validate --profile struct export/ifc/model.ifc
```

`bio validate` 已实现，内置 `struct` / `arch` profile（`schemas/ids/*.ids`）。
IDS 的解析与校验由部署方通过外部校验器环境变量（`BIO_IDS_VALIDATOR_COMMAND`、
`BIO_IDS_VALIDATOR_ARGS`、`BIO_IDS_BASE_DIR` 等）显式启用；未配置、`.ids`
缺失、命令失败或输出不可解析时均保持 `ok: false`。详见
[`packages/bio-cli/README.md`](../packages/bio-cli/README.md)。

CI 门禁建议：

| 检查 | 失败条件 |
|---|---|
| IDS 必需项完整性 | `required` 项缺失 |
| 导出丢弃率 | `dropped / total` 超过阈值（提示投影规则可能有误） |
| 往返稳定性 | 导出 → 导入 → 再导出，两个 IFC 的元素集一致 |
| 跨专业 guid 一致 | 同一构件在两个专业的导出中 guid 相同 |

---

## 7. 版本与演进

| 对象 | 版本策略 |
|---|---|
| profile `version` | 独立于平台版本；语义化 |
| IDS 文件 | 随 profile 版本演进；旧版本保留 |
| `PSet_Platform_*` 属性集 | 独立版本号，见 `schemas/pset/` |
| IFC schema | 目前 `IFC4`；`IFC4X3` 预留 |

> **IFC 本身在动**：[IFC 路线图](https://www.buildingsmart.de/buildingsmart/aktuelles/ifc-roadmap-nach-porto-version-44-kommt-ifc-5-wird-zu-ifc-x) 显示 4.4 → IFC 5 → IFC X 的演进。
> 因此 profile 必须把 `ifcSchema` 显式记录在文件里，导入时据此分派，
> **不能假设"IFC 就是 IFC4"**。

---

## 8. 目录约定

```
schemas/
├── ids/
│   ├── struct.ids          结构交换视图
│   ├── arch.ids            建筑交换视图
│   └── <plugin>/<name>.ids 用户插件的专业 IDS
└── pset/
    ├── Pset_Platform_Structural.v1.json
    └── ...
```

平台**提供** `schemas/pset/` 下的公共属性集 JSON Schema；
各专业 IDS 由插件作者自行编写与维护。
