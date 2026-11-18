# IDS —— 各专业的 BIM 交换视图声明

本目录存放每个专业在 IFC 上的**投影声明**（IDS 文档）。

## 什么是 IDS

**IDS（Information Delivery Specification，ISO 21912-2）** 是 buildingSMART 的正式标准，
用 XML 定义"某个用途下需要哪些 IFC 类、哪些属性"。

对 building-one：它是"这个专业用 BIM 的哪一部分"的**机器可校验**的声明。
详见 `docs/ids-profile-guide.md`。

## 目录约定

```
ids/
├── struct.ids              结构交换视图（平台提供）
├── arch.ids                建筑交换视图（平台提供）
└── <plugin-id>/            用户插件的自有专业
    └── <name>.ids
```

## 谁写什么

| | 内容 | 由谁维护 |
|---|---|---|
| **平台** | `struct.ids`、`arch.ids` | 平台维护者 |
| **插件** | 各自专业的 IDS | 插件作者 |

平台**只定义机制**（解析、校验、注册），不替插件写 IDS。

## 编写要点

1. 用 `required` 表达"缺了这份 IFC 就不完整"的项；
   可选项用 `optional`，建议项用 `recommended`；
2. 只声明**该用途真正需要**的项——IDS 过宽会让校验失去意义；
3. 引用平台公共属性集时写全名，如 `Pset_Platform_Structural.BeamDepth`；
4. IDS 随 profile 版本演进；**旧版本保留**，不要原地改写。

## 校验

```bash
building-one validate --profile struct export/ifc/model.ifc
```

`required` 项缺失 → 失败；`recommended` 缺失 → 警告；
出现 IDS 未声明的内容 → 警告（允许前向兼容）。
