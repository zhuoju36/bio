# DWG / DXF 集成调研与方案

> 状态：**调研报告**（2026-11-18）
> 结论先行：**技术可行、许可证干净、但它是"图纸交换层"，不是"图纸真相"。**

---

## 0. 一句话

DWG/DXF 在 bio 里的地位**与 IFC 完全同构**：
它是**图纸的交换格式**，不是平台的图纸模型。
把它做成"各专业可共享的基础插件"是对的，但共享的必须是**读写与遍历能力**，
不是"以 DWG 为真相"。

---

## 1. 调研对象：CADCraft

[`storytold/cadcraft`](https://github.com/storytold/cadcraft) —— ArtCraft 团队的开源 2D/3D CAD 应用。

| 项 | 情况 |
|---|---|
| 语言 | **纯 Rust**（egui 前端，但 `ui-egui` 以下不依赖 egui，前端可替换） |
| 许可证 | **MIT OR Apache-2.0** ✅ |
| 成熟度 | 早期但活跃；自述"early development" |
| DXF | **原生读写**，R12–2018，ASCII 与二进制 |
| DWG | **读 R13–2018、写 R2000**，通过 [`acadrust`](https://crates.io/crates/acadrust) |
| 平台 | macOS / Windows / Linux / FreeBSD / **WebAssembly** |
| 架构 | `geom / dxf / color / doc / fonts / render / io / engine / ui-egui / mcp` |
| crates.io | 已发布 `cadcraft-doc` / `-dxf` / `-io` / `-geom` / `-engine`（1.4.7） |

### 1.1 DWG 的真正来源：acadrust

| 项 | 情况 |
|---|---|
| crate | [`acadrust`](https://crates.io/crates/acadrust) 0.6.8 |
| 许可证 | **MPL-2.0**（文件级 copyleft） |
| 下载量 | 15.4 万，179★，**今日仍有提交** |
| 能力 | 纯 Rust 读写 DXF（ASCII/二进制）与 DWG（二进制），含 ACIS/SAT 实体 |
| WASM | **明确支持**：`memmap2` 声明在 `cfg(not(target_arch = "wasm32"))` 下 |

### 1.2 许可证链（这一条决定能不能用）

```
bio（MIT OR Apache-2.0）
  └── cadcraft-*  MIT OR Apache-2.0      ✅ 无约束
        └── acadrust  MPL-2.0             ✅ 文件级，未修改即不传染
```

MPL-2.0 与已批准的 `web-ifc` 同级（见 [ADR-0004](adr/0004-license-constraints.md)）：
**只要不修改 acadrust 自身的文件，平台与闭源插件都不受传染**。

> ⚠️ **绝对不要用 GNU LibreDWG**（GPL-3.0）。GPL 比 AGPL 更彻底地传染整个平台，
> 会让"闭源专业插件"这条路彻底断掉——与 ADR-0004 的红线同一条。

---

## 2. 可行性：实测结论

在 `wasm32-unknown-unknown` 上从零构建一个只依赖 `acadrust` 的探针 crate：

| 检查项 | 结果 |
|---|---|
| `default-features = false` 去掉 `rayon` | ✅ 依赖树干净（51 包，无 rayon） |
| `memmap2` 在 wasm32 下被 cfg 排除 | ✅ 不需要额外处理 |
| **wasm32 编译** | ✅ **通过** |
| 读 DWG 的入口 | `DwgReader::from_stream(Cursor::new(&bytes))` → `.read()` → `CadDocument` |
| 读 DXF 的入口 | `DxfReader::from_reader(Cursor::new(bytes.to_vec()))` → `.read()` |
| 编译耗时（wasm32 release，本机） | ⚠️ **19 分 05 秒** |
| wasm 体积（release，探针只触及读函数） | **0.5 MB** |

**注意 DXF 读写的两个坑**：`DxfReader::from_reader` 要求 `'static`，
因此必须传入**拥有所有权**的缓冲区（`bytes.to_vec()`），不能借用切片。

### 2.1 真实成本：编译时间与体积

这是这条路线唯一的实质性代价，必须提前认下来：

| 代价 | 实测 | 缓解 |
|---|---|---|
| **编译时间** | **19 分 05 秒**（wasm32 release，LTO + opt-level=z） | CI 缓存 `target/`；只在改 `sheet-io` 时全量编 |
| **wasm 体积** | **0.5 MB**（release；debug 为 74 MB，几乎全是调试信息） | 见下方说明 |

**关于体积：探针与真实实现差了 7 倍，这件事本身值得记下**

| 版本 | 体积 | 说明 |
|---|---|---|
| 探针（只调 `read_dwg`/`read_dxf`） | 0.5 MB | LTO 把未引用的实体类型全剥掉 |
| **真实实现**（`draft-rs`，用到 Line/Circle/Arc/LwPolyline/Text/Point） | **3.7 MB** | 实体的解析与几何代码被真正链接进来 |

结论修正：**体积不是可以忽略的**。3.7 MB 对一个"打开图纸时才按需加载"的
基础能力可以接受，但**必须懒加载**，不能进首屏。

同时确认：**编译时间仍是主要代价**（原生 14 分 32 秒 / wasm 11 分 56 秒）。

> 这也解释了为什么应当**把依赖隔离在 `sheet-io` 一个 crate**（同 `fem-linalg` 模式）：
> 只有真正调用的代码会被链进 wasm，隔离层是体积控制的第一道闸。

---

## 3. 架构定位：DWG 是 L1x 交换层的第二个成员

按 [ADR-0003](adr/0003-ifc-as-exchange-view.md)（IFC 是交换视图不是真相），
DWG 与之同构：

| | 3D | 2D |
|---|---|---|
| **格式** | IFC | **DWG / DXF** |
| **内容** | 模型（构件、空间关系） | **图纸（图元、图层、标注、块）** |
| **服务** | `ctx.profiles` | **`ctx.sheet`**（新） |
| **交换层** | L1x-a | **L1x-b** |
| **专业侧** | IFC profile（IDS + 投影器） | **图纸 profile（图层约定 + 图元映射）** |
| **是否真相** | ❌ 派生物 | ❌ **派生物** |

```
L1x 交换层
├── L1x-a  IFC      3D 模型交换   → ctx.profiles
└── L1x-b  DWG/DXF  2D 图纸交换   → ctx.sheet      ← 本方案
```

### 3.1 为什么"各专业可共享"

所有专业都有这两件事，而且都是**跨专业**的：

| 用途 | 方向 | 例子 |
|---|---|---|
| **读别人的图** | 输入 | 建筑条件图 → 结构提取轴网、柱位、洞口 |
| **出自己的图** | 输出 | 结构布置图 → DWG 交给建筑/施工方 |

图纸是跨专业的公共载体——**它在平台里的地位与 IFC 相同**，因此放在共享层，
而不是塞进某个专业插件。

### 3.2 但共享的必须只是"读写与遍历"

这是本方案最重要的一条约束：

> **不要采用 cadcraft 的 `doc` 作为 bio 的图纸真相。**

理由与 ADR-0003 拒绝"以 IFC 为运行时模型"完全一致：

- cadcraft 的文档模型是**它自己的**，随它的版本演进；
- 一旦 bio 的图纸真相是它，换后端（acadrust → ODA → 自研）就是重写；
- 专业插件会被迫依赖 cadcraft 的类型，重蹈 ADR-0002 的覆辙。

正确做法：**bio 定义自己的最小图纸契约，cadcraft/acadrust 只做读写后端。**

---

## 4. 最小功能边界

"最基本的 DWG 功能"到底包含什么，需要划清：

| 能力 | 是否最基本 | 说明 |
|---|---|---|
| 读 DWG / DXF → 图元（几何 + 图层） | ★★★ | 核心 |
| 图层列举与过滤 | ★★★ | 专业映射靠它（按图层名提取构件） |
| 2D 渲染（视口） | ★★★ | 否则用户看不见 |
| 写 **DXF** | ★★ | 交付最小闭环；DXF 比 DWG 简单一个数量级 |
| 写 DWG | ★ | 后置（acadrust 支持，但先验证 DXF 链路） |
| 块 / 标注 / 填充的完整语义 | ★ | 后置；先当"不透明图元"搬运 |
| 编辑（画线、捕捉、夹点） | ☆ | **不在范围内**——那是 CAD 应用，不是平台基础插件 |

> 最后一行很重要：CADCraft 是一个 CAD **应用**（命令、捕捉、夹点、参数约束）。
> bio 要从它那里取的是**读写库**，不是把整个 CAD 应用搬进来。

---

## 5. 落地方案

### 5.1 包与仓库划分

沿用 femrs 已验证的模式：**Rust 独立仓库 → WASM 包 → bio 注入消费**。

```
bio-sheet-rs/          独立 Rust 仓库（与 femrs 并列）
├── crates/
│   ├── sheet-core/    图元模型（bio 自己的最小图纸契约）
│   ├── sheet-io/      DWG/DXF 读写（依赖 acadrust）
│   └── sheet-wasm/    wasm-bindgen 绑定
└── ...

bio/
└── packages/bio-sheet/   契约 + 宿主适配（Node loader / 浏览器加载器）
```

> **为什么不放进 femrs 仓库**：领域不同。femrs 是求解内核，sheet 是图纸 I/O。
> 两个仓库各自独立演进、独立发版。

### 5.2 bio 侧契约（`ctx.sheet`）

```ts
interface SheetService {
  /** 打开图纸。format 省略时按扩展名/魔数判断 */
  open(bytes: Uint8Array, format?: 'dwg' | 'dxf'): Promise<SheetDocument>
  /** 导出。v0 只保证 DXF */
  save(doc: SheetDocument, format: 'dxf' | 'dwg'): Promise<Uint8Array>
}

interface SheetDocument {
  readonly format: 'dwg' | 'dxf'
  readonly version: string
  /** 图层表 */
  layers(): readonly SheetLayer[]
  /** 按条件遍历图元（只读视图，避免把后端类型泄漏出去） */
  entities(query?: SheetQuery): Iterable<SheetEntity>
}
```

**关键**：`SheetEntity` 是 bio 自己的扁平类型（几何数组 + 图层 id + 类型标记），
不是 acadrust 的枚举。

### 5.3 专业侧（图纸 profile）

与 IFC profile 同构，各专业定义"我的图长什么样"：

| 专业 | 读取约定 | 写出约定 |
|---|---|---|
| 结构 | 图层名含 `梁\|柱\|轴网` → 提取构件 | 结构布置图图层规范 |
| 建筑 | 平面图 → 房间/墙/门窗 | 平面图图层规范 |
| 机电 | 管线图层 → 管路走向 | 系统图规范 |

**这些约定是专业的，不进核心。** 核心只给"按图层名查询"这类机制。

### 5.4 分阶段

| 阶段 | 内容 | 验收 |
|---|---|---|
| **S0** | 可行性验证（本次已完成） | wasm32 编译通过 ✅ |
| **S1** | `sheet-rs` 最小：读 DXF → 图元数组；写最小 DXF | 往返读写自洽 |
| **S2** | 2D 视口面板（复用 UI 壳的槽位） | 能在主屏看到图纸 |
| **S3** | 读 DWG（真实样本对拍） | 与 CADCraft/ODA 读数一致 |
| **S4** | 图层映射 + 专业提取示例（建筑条件图 → 结构轴网） | 端到端 |
| **S5** | 写 DWG | 交付闭环 |

**S3 的对拍方法**与 femrs 对 OpenSees 对拍同理：
准备真实 DWG 样本库，比对图元数量、图层表、包围盒，差异逐项归因。

---

## 6. 风险

| # | 风险 | 影响 | 缓解 |
|---|---|---|---|
| R1 | **编译时间 19 分钟**（实测） | 开发与 CI 体验 | CI 缓存 `target/`；增量构建；改上层 crate 不必重编 |
| R2 | wasm 体积（下界 0.5 MB，完整遍历会更大） | 首屏加载 | 懒加载；依赖隔离让 LTO 剥掉未用代码 |
| R3 | **DWG 版本兼容** | 国产软件导出的文件常不标准 | 建真实样本对拍库；解析失败要**显式报错并列出跳过项** |
| R4 | acadrust 处于活跃开发（0.6.x） | API 可能变动 | 版本锁定 + 隔离在 `sheet-io` 一个 crate（同 femrs 的 `fem-linalg` 模式） |
| R5 | 把 CAD 应用能力当成平台能力 | 范围失控 | 明确不做编辑/捕捉/夹点 |
| R6 | 误用 cadcraft 的 `doc` 当真相 | 架构污染 | 本文件 §3.2 的硬约束 |

---

## 7. 待决问题

| # | 问题 | 影响 |
|---|---|---|
| D1 | `ctx.sheet` 放 L1x（交换层）还是 L3（能力服务）？本报告倾向 **L1x**，因为它是格式而非能力 | 契约位置 |
| D2 | DWG 解析在浏览器（wasm）还是服务端（native）？体积 vs 部署自由度 | 运行时拓扑 |
| D3 | 图元模型覆盖到哪一层？只做几何+图层，还是要保留块/标注语义？ | 契约范围 |
| D4 | 是否复用 cadcraft-doc 的实体模型（不作为真相，只作为编辑期模型）？ | 与 §3.2 的张力 |
| D5 | 图纸与"2D 出图"（`ctx.render2d`）的边界——图纸是数据，出图是表现 | 与 L3 的分工 |
