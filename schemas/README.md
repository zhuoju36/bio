# schemas —— 机器可读的契约

本目录存放平台公开的**机器可读**契约。规则：

| 目录 | 内容 | 维护方 |
|---|---|---|
| `ids/` | 各专业的 IDS（Information Delivery Specification） | 各专业插件作者；平台提供公共部分 |
| `pset/` | 平台扩展属性集的 JSON Schema | 平台 |

## 命名与版本

```
pset/PSet_Platform_Structural.v1.json      ← 公共属性集，主版本 1
ids/<discipline>/<name>.ids                ← 专业 IDS
```

- 属性集遵循 **`IfcPropertySet` 的命名约定**：`PSet_<Owner>_<Name>`；
- 平台拥有的属性集以 `PSet_Platform_` 前缀标识；
- 版本号写在属性集内（`version` 字段），**不写进属性集名**——
  因为 IFC 属性集名里带版本号会让读取方无法判断兼容性。

> 关键：`PSet_Platform_Structural` 与 `PSet_Platform_Structural.v2`
> 是**两个不同的属性集名**，而不是同一个名字的两种版本。
> 读取方遇到不认识的名字应当**忽略并告警**（见 `docs/ids-profile-guide.md` §4.1）。

## 公共属性集

| 属性集 | 用途 | 状态 |
|---|---|---|
| `PSet_Platform_ProfileRef` | 标记所用 profile 与版本 | 待定义（P3） |
| `PSet_Platform_GeometryRef` | 渲染网格引用 + 生成器版本 | 待定义（P3） |
| `PSet_Platform_Structural` | 构件的结构分析属性 | 待定义（P2/P3） |

## 格式约定

- JSON Schema，draft 2020-12
- 文件名以 `.v<major>.json` 结尾，主版本递增时保留旧文件
- 改动属性集内容若**新增可选字段** → 主版本不变；
  **改变字段语义或删除字段** → 主版本 +1
