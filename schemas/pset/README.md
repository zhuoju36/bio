# PSet —— 平台扩展属性集

本目录存放平台扩展属性集的 **JSON Schema**。

## 为什么用 JSON Schema 而不是 IFC 实体

平台扩展**只使用 IFC 原生机制**承载语义：`IfcPropertySet` + `IfcRelDefinesByProperties`。
绝不新增 IFC 实体类型——那会破坏互操作性，让第三方工具读不了平台产出的文件。

代价是 IFC 属性集**没有强类型约束**（`IfcPropertySingleValue` 只有 Name 与 NominalValue）。
JSON Schema 正是用来补上这一层的：约束放在平台侧，IFC 侧仍保持标准兼容。

```
强类型约束  →  schemas/pset/*.json   （平台侧，CI 校验）
IFC 兼容承载 →  IfcPropertySet       （IFC 侧，第三方可读）
```

## 公共属性集

| 文件 | 用途 | 状态 |
|---|---|---|
| `PSet_Platform_ProfileRef.v1.json` | 标记所用 profile 与版本 | 待定义（P3） |
| `PSet_Platform_GeometryRef.v1.json` | 渲染网格引用 + 生成器版本 | 待定义（P3） |
| `PSet_Platform_Structural.v1.json` | 构件的结构分析属性 | 待定义（P2/P3） |

## 通用字段约定

每个属性集 JSON Schema 至少声明：

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://building-one.dev/schemas/pset/PSet_Platform_GeometryRef.v1.json",
  "title": "PSet_Platform_GeometryRef",
  "type": "object",
  "properties": {
    "Name": { "const": "PSet_Platform_GeometryRef" },
    "Version": { "type": "string" },
    "Properties": { "type": "object" }
  },
  "required": ["Name", "Version", "Properties"]
}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `Name` | ✅ | 属性集名，须与 IFC 中的 `IfcPropertySet.Name` 一致 |
| `Version` | ✅ | 属性集自身版本（独立于平台版本） |
| `Properties` | ✅ | 属性字典 |

## 演进规则

| 改动 | 主版本 |
|---|---|
| 新增可选属性 | 不变 |
| 新增必填属性 | **+1**（旧文件将不再合规） |
| 改变属性语义 / 删除属性 | **+1** |
| 仅修正文档描述 | 不变 |

> 属性集**名里不带版本号**（`PSet_Platform_GeometryRef` 而不是
> `PSet_Platform_GeometryRef_v1`）。带版本号会让读取方无法判断兼容性——
> 它会看到两个不同名字的同名概念。新增属性集以**新名字**引入，旧名保留一个弃用期。
