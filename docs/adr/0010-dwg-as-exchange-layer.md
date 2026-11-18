# ADR-0010：DWG/DXF 作为 2D 图纸交换层，与 IFC 同级

- **状态**：已接受
- **日期**：2026-11-18
- **影响**：新增 L1x-b 交换层、`ctx.sheet` 契约、DWG 后端的选型红线

---

## 背景

各专业都需要读别人的图（建筑条件图）与出自己的图（结构布置图）。
用户提出把"最基本的 DWG 功能"做成各专业共享的基础插件。

调研了 [`storytold/cadcraft`](https://github.com/storytold/cadcraft)（MIT OR Apache-2.0，
纯 Rust CAD 应用，DXF 原生、DWG 经 `acadrust`）与
[`acadrust`](https://crates.io/crates/acadrust)（MPL-2.0，纯 Rust DXF/DWG 读写）。
完整调研见 [`docs/dwg-integration.md`](../dwg-integration.md)。

---

## 决策

### 一、DWG/DXF 是 L1x 交换层的第二个成员

```
L1x 交换层
├── L1x-a  IFC      3D 模型交换   → ctx.profiles
└── L1x-b  DWG/DXF  2D 图纸交换   → ctx.sheet      ← 新增
```

图纸在平台里的地位**与 IFC 完全相同**：行业标准、跨专业公共载体、
**是交换视图而不是真相**。

### 二、不采用 cadcraft 的文档模型作为平台真相

`cadcraft-doc` 提供完整的图纸数据库（实体、符号表、块、布局、写时复制存储）。
它很好，但**不能**成为 bio 的图纸真相——与 [ADR-0003](0003-ifc-as-exchange-view.md)
拒绝"以 IFC 为运行时模型"完全同理：

- 后端一旦是真相，换后端就是重写；
- 专业插件会被迫依赖 cadcraft 的类型（重蹈 [ADR-0002](0002-cordis-adapter-layer.md) 的覆辙）。

**bio 定义自己的最小图纸契约**（图元 + 图层 + 只读遍历视图），
cadcraft / acadrust 只做**读写后端**。

### 三、许可证红线：只用 acadrust，绝不用 LibreDWG

| 组件 | 许可 | 结论 |
|---|---|---|
| `cadcraft-*` | MIT OR Apache-2.0 | ✅ |
| `acadrust` | **MPL-2.0** | ✅ 文件级，与已批准的 `web-ifc` 同级 |
| `GNU LibreDWG` | **GPL-3.0** | ❌ **禁用**——GPL 比 AGPL 更彻底地传染整个平台，闭源插件之路彻底断掉 |

### 四、范围：只做读写与遍历，不做 CAD 应用

CADCraft 是 CAD **应用**（命令、捕捉、夹点、参数约束）。
bio 取了它的**库**，不搬它的应用能力。

| 做 | 不做 |
|---|---|
| 读 DWG/DXF → 图元 + 图层 | 编辑、捕捉、夹点 |
| 图层查询与过滤 | 命令行、图纸空间布局编辑 |
| 写 DXF（v0 保证）/ DWG（后置） | 参数约束求解 |
| 2D 视口渲染 | 完整 CAD 交互 |

### 五、可行性已实测，代价必须认下来

在 `wasm32-unknown-unknown` 上实测：

- `acadrust` **编译通过**（`default-features = false` 去掉 rayon；`memmap2` 已被其 cfg 排除）
- **wasm32 release 编译 19 分 05 秒** —— 这是主要代价
- release wasm **0.5 MB**（探针只触及读函数，LTO 剥掉其余；这是下界不是终值）

结论：**体积不是主要问题，编译时间才是。** 缓解：CI 缓存 `target/`、
懒加载、依赖隔离在 `sheet-io` 一个 crate（同 femrs 的 `fem-linalg` 模式，
隔离层同时是体积控制的第一道闸）。

---

## 理由

**与 IFC 同构是架构一致性的要求。** 平台已经有一条清晰的规律：
**交换格式归 L1x，专业语义归 L2**。图纸若不是 L1x，就会出现"IFC 走交换层、
DWG 走各专业"的分裂——同一个概念两种地位，是最容易积累技术债的结构。

**共享的必须只是"读写与遍历"。** 各专业共享的是"能读能写图纸"这件事，
不是"我的图长什么样"。后者是图纸 profile，属专业。

**许可证是不可逆的决策。** 一旦引入 GPL 组件，整个平台被迫 GPL，
"核心开源、插件可闭源"的定位当场失效。这条比任何技术选型都硬。

**范围失控比体积更危险。** 把 CAD 应用的编辑能力搬进平台，
平台就会变成一个难维护的半成品 CAD——而它本应是"插件宿主 + 协调层"。

---

## 被否方案

| 方案 | 否决理由 |
|---|---|
| 以 cadcraft-doc 为平台图纸真相 | 换后端即重写；专业插件被迫耦合第三方类型 |
| 用 GNU LibreDWG | GPL-3.0，闭源插件无路（ADR-0004 红线） |
| 各专业插件各自接 DWG 库 | 重复实现；同一张图在不同专业里读出不同结果 |
| 把 CADCraft 整体作为基础插件 | 那是 CAD 应用，不是基础能力；范围失控 |
| 先只做 DXF、DWG 永远不做 | 用户的核心诉求就是 DWG；DXF 只能作为中间步骤 |

---

## 后果

**正面**
- 图纸与 IFC 地位一致，架构没有分裂
- 换 DWG 后端（acadrust → ODA → 自研）只需替换 `sheet-io` 一个 crate
- 许可证干净，闭源专业插件仍可用
- 已有实测的 wasm 可行性，不是纸上方案

**负面**
- 多一个 Rust 仓库与 WASM 产物（构建链成本）
- 首次编译 >10 分钟，CI 必须缓存
- 图纸契约要自己定义并维护（不能白拿 cadcraft 的实体模型）
- DWG 版本兼容需要真实样本对拍，不能只靠单元测试

**中立**
- `ctx.sheet` 的具体位置（L1x 还是 L3）与运行时拓扑（浏览器 wasm vs 服务端 native）
  仍待决，见 `docs/dwg-integration.md` §7

---

## 关联

- `docs/dwg-integration.md` —— 完整调研、实测数据与分阶段计划
- [ADR-0003](0003-ifc-as-exchange-view.md)（交换视图不是真相）· [ADR-0004](0004-license-constraints.md)（许可证红线）· [ADR-0002](0002-cordis-adapter-layer.md)（契约不泄漏具体库）
