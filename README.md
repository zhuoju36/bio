# bio

> 面向建筑工程设计的**联邦式专业插件平台**。
> 核心只提供运行时、共享契约与协调层；各专业模型由插件各自提供；BIM（IFC）是交换视图，不是真相来源。

[![status](https://img.shields.io/badge/status-v0.1%20draft-orange)]()
[![license](https://img.shields.io/badge/license-MIT-blue)]()
[![test](https://img.shields.io/badge/tests-7%20passing-brightgreen)]()

---

## 这是什么

建筑、结构、水、暖、电——五个专业，五套语义。传统做法是塞进一个通用 BIM 模型，
结果退化成"最低公分母 + 无类型属性袋"。

**bio 走联邦路线**：

- 各专业持有**自己的**模型，形状贴合本专业语义（结构模型原生就是结点/单元/约束/荷载集）；
- 跨专业问题在模型**之外**由协调层解决；
- IFC 只是各专业模型的**有损投影**，随时可重新生成；
- 核心是**契约**，不是某个具体实现——插件只依赖 `@zhuoju36/bio-core`。

新增一个专业插件，它**立刻**参与跨专业协调，不需要任何中心化集成。
这就是平台的全部价值主张。

## 当前状态

**v0.2 alpha。** 结构专业已可端到端使用（建模 → 派生 → 求解 → 结果 → 施工阶段），
并有可运行的 3D 界面；IFC 交换、协调层 checker、出图仍未开始。

| 阶段 | 内容 | 状态 |
|---|---|---|
| **P0** | 仓库骨架 + 契约包（标识/空间/模型/协调/profile/事件/插件清单/版本范围） | ✅ |
| **P1** | Cordis 宿主适配层 + 插件装载 + 事件桥接 + SDK 边界 | ✅ |
| **P2** | 结构专业模型 + `femrs` 接入 `ctx.solver` | ✅ |
| P2.5 | 3D 界面（三层布局 + 组合点 + Ribbon 骨架）、施工阶段（线性 + 几何非线性） | ✅ 进行中 |
| P3 | IFC 交换框架：profile + IDS + 投影器 + CI 校验 | ⬜ |
| P4 | 协调层落地：空间索引 + 第一个跨专业 checker | ⬜ |
| P5 | 渲染出图 + 智能体起草计算书 + 端到端演示 | 🟡 部分（AI 面板 + 提案→确认→执行） |

### 已经能做的事

| 能力 | 说明 |
|---|---|
| 结构分析 | 线性静力 / 重力 / 模态 / 屈曲 / 时程 / 几何非线性 / 弧长法 / P-Δ / 施工阶段（线性 + 几何非线性） |
| 单元 | 桁架、框架（2D/3D，共旋、塑性铰）、壳（含共旋）、索、四边形/三角形/六面体/四面体 |
| 荷载 | 样式 → 工况 → 组合三层（与 SAP2000 同构）；面荷载、温度、预应力、支座沉降 |
| 结果 | 位移、反力、端力（六分量，含局部轴口径说明）、内力图、变形、施工阶段累计/增量 |
| 界面 | 三栏 + 底栏表格 + AI 条；默认**点线**显示（构件 1 个 draw call、结点 1 个）；工作平面（CPlane）与楼层锁定 |
| 数值纪律 | 每个特性都有解析解/基准/独立路径对拍；缺数据显式报错，不静默零 |

> 路线图详见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) §8。

### 最近的真机验收

| 任务 | 内容 | 结果 |
|---|---|---|
| [P96](docs/ui-mockups/real/p96-toolnames.md) | 模型侧工具函数名规范化：点号→下划线、64 位截断+短 hash、撞名 `_2`；模型返回后映射回真实名；带点名导致 DeepSeek/Kimi 400 的真实修复 | 42/42（`p96-acceptance.mjs`，端口 5178/5177） |
| [P94](docs/ui-mockups/real/p94-ai-feedback.md) | AI 助手发送后的可见反馈：发送即展开、工具行标签、完成标记、错误原文、折叠条 spinner/未读点、未配置「去设置」 | 38/38（`p94-acceptance.mjs`，端口 5150/5149） |
| [P89](docs/ui-mockups/real/p89-tools.md) | 结构编辑类 AI 工具：构件 / 荷载可逆编辑、`struct.undo/redo` 与应用内 Ctrl+Z 共用同一份历史、服务端锁、网关 `reversible + confirmed` | 57/57（`p89-acceptance.mjs`，端口 5155） |

## 快速开始

```bash
git clone <repo-url> bio && cd bio
pnpm install      # 需要 pnpm 11+（仓库用 pnpm workspace，见 pnpm-workspace.yaml）

pnpm test          # 2260 个测试（契约 + 宿主 + 清单 + 依赖图/命令栈 + 结构 + 图纸 + 界面）
pnpm run typecheck # 严格模式类型检查
pnpm run build     # 产出 dist/

pnpm run demo:plugin   # 最小插件演示

# 最小可交互 UI（需先构建 femrs 的 WASM，见该示例 README）
pnpm run demo:web          # → http://127.0.0.1:5199
```

零运行时依赖：契约包只用 Web 标准 API，
Node 18+ 与浏览器均可直接引用。

## 仓库结构

```
bio/
├── docs/
│   ├── ARCHITECTURE.md          ← 锚定文档，先读这个
│   ├── coordination-spi.md      ← 协调服务契约
│   ├── identity-and-spatial.md  ← 标识与空间契约
│   ├── ids-profile-guide.md     ← IFC profile 指南
│   ├── terminology.md            ← 中英文术语约定（唯一权威）
│   ├── ui-layer.md               ← UI 层（L5）设计
│   ├── ui-plan.md                ← 界面路线与现状（含远期：桌面打包）
│   ├── ui-shared-components.md   ← UI 共享部分与基础插件
│   ├── dwg-integration.md        ← DWG/DXF 集成调研与方案
│   ├── cad-base-plugin.md        ← CAD 编辑作为基础插件
│   ├── struct-plugins.md         ← 结构专业插件规划
│   ├── struct-model-layers.md    ← 工程模型 vs 分析模型
│   └── adr/                     ← 架构决策记录
├── rfcs/                        ← 契约变更流程
├── schemas/
│   ├── ids/                     ← 各专业的 IDS 声明
│   └── pset/                    ← 平台扩展属性集的 JSON Schema
├── packages/
│   ├── bio-core/                  ← @zhuoju36/bio-core：纯契约，零运行时依赖
│   ├── bio-host/                  ← @zhuoju36/bio-host：Cordis 适配层 + 清单装载
│   ├── bio-sdk/                   ← @zhuoju36/bio-sdk：插件唯一需要依赖的包
│   ├── bio-ui/                    ← @zhuoju36/bio-ui：UI 外壳（左栏/槽位/设置）
│   ├── bio-draft/                 ← @zhuoju36/bio-draft：图纸契约（L2 基础专业）
│   ├── bio-plugin-cad/            ← CAD 基础专业：图纸编辑 + 工具表
│   ├── bio-plugin-ai/             ← AI 助手：把工具表交给模型（消费方，不是层）
│   ├── bio-struct-analysis/       ← IR 契约 + 单元类型注册表 + 求解器契约
│   ├── bio-struct-model/          ← 结构工程模型 + 派生规则 + 依赖图 + 撤销 + 轴网生成
│   ├── bio-struct-solver-femrs/   ← femrs 求解器适配
│   ├── bio-struct-from-draft/     ← 结构专业：从图纸提取构件
│   ├── bio-plugin-struct/         ← 结构界面插件：3D 视口（点线/实体）、平衡校核
│   ├── bio-plugin-struct-workbench/ ← 工作台：模型树 + 属性/荷载/结果 + 底栏四表
│   ├── bio-plugin-struct-solver-femrs/ ← 求解器装配 + 阶段编排
│   ├── bio-plugin-struct-multistory/  ← 楼层分组与层间位移角
│   ├── bio-plugin-struct-tools/   ← 结构工具表（给 LLM 用）
│   ├── bio-plugin-library-cn/     ← 材料/截面库（导入即快照）
│   ├── bio-plugin-norm-cn/        ← 规范验算（占位，条文后置）
│   └── bio-settings/              ← 设置存储
└── examples/
    ├── bio-example-hello-plugin/  ← 最小插件示例
    └── bio-demo-web/              ← 最小可交互 UI：3D 视口 + 求解结果（可运行）
```

依赖方向严格单向：`sdk → host → core`；结构域契约包 `struct-analysis → core`（不反向依赖任何具体专业模型）。

## 核心设计决策

二十二条 ADR，附完整论证：

| ADR | 决策 | 一句话理由 |
|---|---|---|
| [0001](docs/adr/0001-federated-discipline-models.md) | 联邦式专业模型，而非统一 BIM 模型 | 统一模型会退化为最低公分母；结构模型原生就该是分析模型 |
| [0002](docs/adr/0002-cordis-adapter-layer.md) | Cordis 置于适配层之下 | 上游仍是 RC 且明说 API 不稳定；插件不应被上游 breaking change 击穿 |
| [0003](docs/adr/0003-ifc-as-exchange-view.md) | IFC 是交换视图，不是真相 | IFC 在交换上无与伦比，在建模上力不从心；新增实体类型会终结互操作性 |
| [0004](docs/adr/0004-license-constraints.md) | 禁用 xeokit（AGPL-3.0） | 核心一旦 AGPL，用户的闭源专业插件就无处可去 |
| [0005](docs/adr/0005-platform-facade-and-manifest.md) | 单一门面 `ctx.bio` + 平台自有清单层 | 平铺通用名槽位会让撞名风险由全体插件承担；清单要承载 `sdkRange`/`trustLevel` |
| [0006](docs/adr/0006-vertical-recompute-horizontal-reconciliation.md) | 纵向重算，横向核对 | 跨专业没有依赖边，横向只做矛盾核对——协调层因此无状态、无失效逻辑 |
| [0007](docs/adr/0007-engineering-model-vs-analysis-model.md) | 工程模型与分析模型分层 | 梁≠frame 单元、工程节点≠FEM 结点、轴线无 FEM 对应物；换求解器只重新派生 IR |
| [0008](docs/adr/0008-ui-layer.md) | UI 独立成 L5 层，与渲染分离 | 核心要能无头运行；渲染是可替换的；UI 撤销是"当前活动专业"的 |
| [0009](docs/adr/0009-ui-shared-components.md) | L5 内部分三层：机制/共享组件/专业内容 | 共享性由**依赖**决定，不由专业决定；共享组件做基础插件而非库 |
| [0010](docs/adr/0010-dwg-as-exchange-layer.md) | DWG/DXF 是 2D 图纸交换层，与 IFC 同级 | 交换格式归 L1x、专业语义归 L2；不采用第三方文档模型当真相 |
| [0011](docs/adr/0011-cad-editing-as-base-profession.md) | CAD 编辑是「基础专业」，L2 分两类 | 它有持久文档 + 编辑运行时，不是无状态能力；工程专业可软依赖它 |
| [0012](docs/adr/0012-discipline-profiles.md) | 专业 profile 是装配层的命名组合 | 同一二进制、不同专业得到不同工作环境；CAD 基线自动进入每个 profile |
| [0013](docs/adr/0013-settings-from-config-schema.md) | 设置从插件 Config schema 派生 | 加设置不写界面代码；cordis 接受 Standard Schema，bio 零依赖自写 schema |
| [0014](docs/adr/0014-loader-as-runtime-engine.md) | cordis loader 做运行时引擎，条目模型仍归 bio | 要它的热更新，不要丢信任级别与软依赖；`ctx.baseUrl` 顺序错了条目会静默不挂载 |
| [0015](docs/adr/0015-client-side-plugins.md) | 客户端插件：界面也归插件 | 换 profile 必须同时换掉能力与界面；插件加载失败要持久可见 |
| [0016](docs/adr/0016-llm-as-caller.md) | LLM 是一等调用方，不是一等层 | 模型可以选路、不能算数；契约先于模型，MCP 只是外部 host 的一扇门 |
| [0017](docs/adr/0017-struct-core-and-specializations.md) | 通用结构核心与特化插件：三层数据与编排 | 楼层/跨/节间不是普适概念；结果过期比报错危险得多 |
| [0018](docs/adr/0018-norm-checks-as-plugins.md) | 规范验算是一类可插拔插件 | 特化与规范正交：绑在一起是 N×M，解耦是 N+M；核心不含条文 |
| [0019](docs/adr/0019-material-and-section-libraries.md) | 材料与截面库是可插拔插件 | 库升级不该静默改变已完成的计算：导入即快照，不是引用 |
| [0020](docs/adr/0020-load-patterns.md) | 荷载样式层：Pattern → Case → Combination | 与 SAP2000 同构；组合只引用工况，不嵌套 |
| [0021](docs/adr/0021-sign-conventions.md) | 符号与内力约定：一个概念一个名字 | 下标即所属轴；柱与梁的同一分量指向可能相反，必须写明 |
| [0022](docs/adr/0022-construction-stages.md) | 施工阶段：增量载荷 + 零应力安装状态 | 一次成型不承担安装前变形；非线性阶段化已实现，壳/拆除后置 |

## 设计原则

每条原则都附带"因此我们拒绝什么"——不能否决方案的原则不是原则。

1. **联邦优先于统一** —— 拒绝一个试图服务全部专业的通用领域模型
2. **共享服务，不共享模型** —— 统一标识、空间、单位、材料身份；不统一领域语义
3. **交换视图，不做真相** —— IFC 随时可重新生成
4. **契约优先于实现** —— 承诺的是接口与语义，不是某个具体库
5. **确定性优先于智能** —— 进入计算书的数值必须来自确定性求解器，并带来源标记
6. **显式失败优先于静默降级** —— 读不懂就说读不懂

## 许可

**MIT**（单一许可，不再提供 Apache-2.0 选项）。

选 MIT 而不是双许可的理由：本项目没有专利条款需求，双许可只增加使用者的
选择成本；MIT 与我们的全部依赖兼容，**闭源专业插件可以自由使用本平台**。

**核心只依赖宽松许可的组件**（MIT / BSD / MPL-2.0 / LGPL-3.0 / Apache-2.0），
其中 MPL/LGPL 类依赖保持"动态链接/不修改"的使用方式。
新增依赖前必须先查许可证——见 [ADR-0004](docs/adr/0004-license-constraints.md)。

本仓库**不包含**任何标准或规范文本。GB/T、JGJ、CJJ 等可能受著作权保护，
其内容由用户自行获取；平台只定义 `ctx.norm` 的 SPI。

## 命名与发布

| 项 | 状态（2026-11-18 实测） |
|---|---|
| 仓库名 | `bio`（Building-in-One） |
| npm 裸名 | `bio` —— **已被占用**（bio parser），不可用 |
| npm 作用域 | `@zhuoju36` —— npm 账号存在，全部包名可用 |
| npm 包 | `@zhuoju36/bio-core` · `-host` · `-sdk` · `-struct-analysis` |
| GitHub 账号/组织名 | `bio` —— 待注册 |

> 选 `@zhuoju36` 作用域有两个原因：裸名 `bio` 已被占用；
> 且个人作用域发布零摩擦（不需要先建组织）。
> 包名带 `bio-` 前缀是为了在 npm 上一眼看出归属。

## 参与

- **契约变更** → 走 [`rfcs/`](rfcs/README.md) 流程，不要直接改代码
- **架构决策** → `docs/adr/`，格式参照现有四则
- **示例** → `examples/`，必须零配置可跑
- **任何改动** → `pnpm test && pnpm run typecheck` 必须绿

## 相关项目

- [`femrs`](../femrs) —— Rust 结构有限元内核 → WASM → TS，本项目的求解器内核
- [`draft-rs`](../draft-rs) —— DXF/DWG 读取内核 → WASM，本项目的图纸 I/O
