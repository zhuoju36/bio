# BiO —— Building in One

> AI 驱动、面向工程领域的**组合式插件化设计平台**。
> 核心只提供运行时、共享契约与协调框架；各专业模型与能力由插件按需装配，以 BIM（IFC）作为跨专业交换视图。

**中文** | [English](README.en.md)

[![npm](https://img.shields.io/npm/v/@building-in-one/bio?color=cb3837&label=npm)](https://www.npmjs.com/package/@building-in-one/bio)
[![status](https://img.shields.io/badge/status-v0.2%20alpha-orange)]()
[![license](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D24%20LTS-brightgreen)]()
[![ai-tools](https://img.shields.io/badge/AI%20tools-266%20registered-informational)](docs/ai-tools/index.md)
[![coverage](https://img.shields.io/badge/coverage-90.3%25-yellowgreen)](docs/coverage.md)

---

> ⚠️ **本软件是设计辅助工具，不用于施工图审查、执业签字，也不作为竣工/验收依据。**
> 结构计算、规范验算、AI 输出与导出文件**必须由注册工程师复核**；本软件按“现状”提供，不作任何明示或默示担保，使用风险自担。AI 可能出错或产生幻觉，导出/脚本/求解等关键动作受策略与人工边界约束。
> 全文见 **[DISCLAIMER.md](DISCLAIMER.md)**（[English summary](DISCLAIMER.md#english-summary-non-binding)）。

---

## 这是什么

**BiO（Building in One）** 旨在通过开源协作、现代前端工程与原生 AI 工作流，改变传统工程软件封闭、昂贵且交互陈旧的现状：

- **原生 AI 驱动与可信工程边界**：AI 是平台一等调用方，现已注册 **266 条工具（16 篇手册主题）**，按工作台 Profile 自动注入专业规则包。所有文档写工具受策略网关控制、按真实文档 undo 栈对账，支持 KV-Cache 前缀冻结、安全 Markdown 渲染、`/compact` 语义压缩、`/plan` 三角色协同与一键「撤销本轮」。
- **人机协作设计**：精细建模、捕捉绘图与参数指定通过现代 3D 视口与桌面级组件完成，AI 与界面共享同一份 `Ctrl+Z` 撤销栈，随时人工介入接管。
- **组合合作、即插即用**：基于 **Cordis** 插件架构与 `@building-in-one/bio-sdk` 严格单向边界（`sdk → host → core`），按 Profile 热插拔装配二维绘图、三维建模、建筑方案或结构设计工作台；新增专业插件即参与跨专业协同，无需中心化侵入修改。
- **确定性数值纪律**：有限元求解（`femrs` Rust/WASM）与几何造型（OCCT WASM / 可选原生 Sidecar、Manifold、libfive）全部经过解析解或独立路径对拍；缺少数据或能力时显式报错，绝不静默补零或编造结论。
- **现代化用户体验**：基于自研 `@building-in-one/bio-ui` 原语与模式组件（`DialogShell`、`Tree`、`Table`、`CommandDock`、`PropertyInspector`），支持深/浅双主题、三栏可停靠布局、点线/实体截面切换与高性能视口渲染。

---

## 当前状态

**v0.2 alpha。** 结构分析、钢结构/混凝土规范设计（偏置/D/C 云图/报告）、二维 DXF 绘图、三维 NURBS/B-Rep/网格/SDF 建模以及 AI 助手均已端到端跑通并具备真机 Playwright 验收；P3（IFC 交换框架）与 P4（空间协同 Checker）按路线图推进中。

| 阶段 | 内容 | 状态 |
|---|---|---|
| **P0** | 仓库骨架 + 共享契约包（标识/空间/模型/协调/Profile/事件/插件清单/版本范围） | ✅ |
| **P1** | Cordis 宿主适配层 + 插件装载/热重载 + 事件桥接 + SDK 边界 | ✅ |
| **P2 / P2.5** | 结构模型派生与撤销 + `femrs` WASM 求解 + 3D 视口 + 线性/非线性施工阶段 | ✅ |
| **P3** | IFC 交换框架：Profile + IDS + 投影器 + CI 校验 | ⬜ |
| **P4** | 协调层落地：空间索引 + 跨专业 Checker | ⬜ |
| **P5** | 渲染出图 + 智能体起草计算书 + 端到端演示 | 🟡 部分（AI 面板、KV-Cache 上下文、复合撤销与安全 Markdown 已交付；自动计算书/出图持续推进） |
| **P6–P10+** | DXF / `.s2k` / `.3dm` / glTF / STEP 交换、钢与混凝土设计插件（3D D/C 云图）、三维 CAD（OCCT WASM + 原生 Sidecar）、Grid/SDF、`bio-ui` 原语与模式组件、AI 266 工具集 | ✅ 已交付（详见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) 与 [`docs/ui-mockups/real/`](docs/ui-mockups/real/)） |

### 已经能做的事

| 领域 | 已交付核心能力 |
|---|---|
| **结构建模与求解** | 线性静力、重力、模态、屈曲、时程、几何非线性、弧长法、P-Δ、线性/非线性施工阶段；桁架/框架（含变截面）/壳/索/体块单元；工况→组合→反应谱库→全局单位切换→跨间解析内力图→结果持久化 |
| **规范设计插件** | **钢结构设计**（`bio-plugin-steel-design`，GB 50017 / JGJ 99）与 **混凝土设计**（`bio-plugin-concrete-design`，GB 50010 / GB 55008 / GB/T 50011 / JGJ 3）：设计首选项、设计组、构件覆盖项、3D D/C 利用率云图及 CSV/Markdown/HTML 报告 |
| **二维制图** | `bio-draft` + `bio-plugin-cad` + `draft-rs`（WASM）：曲线/圆/弧/多段线/填充建模、对象捕捉、交点打断、窗口/交叉框选、图层行内编辑、可停靠命令坞（`CommandDock`）、DXF 导入导出 |
| **三维 CAD / 网格 / SDF** | `bio-geo` / `bio-geo-model` + OCCT WASM（与可选原生 OCCT 7.9.1 Sidecar）：NURBS 曲面、B-Rep 多重曲面分割/提取/偏移/抽壳/重建/混接/匹配/反修剪、Gumball、Manifold 网格布尔与 QuadRemesh、libfive SDF、`STEP/IGES/BREP/.3dm/glTF` 交换 |
| **AI 助手与 Harness** | **266 条工具 / 16 篇手册**；按 Profile 注入规则包；DeepSeek / Kimi 流式适配；KV-Cache `tail` 隔离；`<untrusted_context>` 防注入；写操作 undo 对账与一键「撤销本轮」；安全 Markdown 渲染与 `/compact` 语义压缩 |
| **工作台界面（UI）** | `@building-in-one/bio-ui`：深/浅主题、三栏+底栏可拖拽布局、`DialogShell`、`Tree`、`Table`（列宽拖拽/显隐/多级表头）、`CommandDock`、`PropertyInspector` |

### 最近的真机验收摘录

| 任务 | 内容摘要 | 结果 |
|---|---|---|
| [P332](docs/ui-mockups/real/p332-acceptance.mjs) | AI 助手安全 Markdown 渲染器（零 `innerHTML`、代码高亮框、链接校验与流式增量更新） | 64/64（0 pageerror） |
| [P331](docs/p331-result-color-3d-cloud.md) | 钢结构与混凝土 3D D/C 云图接入结果视图切换与选用状态失效判定 | 80/80（`p331-acceptance.mjs`） |
| [P328–P330](docs/ui-mockups/real/p329-acceptance.mjs) | `CommandDock` 富候选与三维迁入、`Table` 列宽拖拽/列显隐/多级表头、可编辑 `PropertyInspector` | 84/84 · 75/75 · 84/84 |
| [P327](docs/p327-concrete-design.md) | 独立混凝土设计插件 `bio-plugin-concrete-design`（GB 50010 / GB 55008 / GB/T 50011 / JGJ 3） | 121/121 |
| [P318–P319](docs/design-system-p319-patterns.md) | 统一基础原语（`DialogShell` / `NumberInput` / `Toast` / `ColorSwatch`）与四大模式组件跨插件迁移 | 50/50 · 60/60 |
| [P315](docs/ui-mockups/real/p315-acceptance.mjs) | 反应谱库 CRUD、全局显示单位换算（`inputHash` 不变）、体块/面/框架独立显隐；AI 工具手册扩至 266 条 | 72/72 |
| [P296](docs/p296-steel-design.md) | 独立钢结构设计插件 `bio-plugin-steel-design`（GB 50017 压弯/拉弯、抗震 $\gamma_{RE}$、D/C 云图与报告） | 111/111 |

> 完整架构与各阶段交付记录见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) 与 [`docs/ui-mockups/real/`](docs/ui-mockups/real/)。

---

## 快速开始

### 一行命令体验（推荐，需要 Node.js ≥ 24 LTS）

已发布至 npm（[`@building-in-one/bio`](https://www.npmjs.com/package/@building-in-one/bio)），无需克隆源码即可本地启动工作台：

```bash
# 免安装直接体验（默认三维建模套件，自动打开浏览器）
npx @building-in-one/bio

# 按专业套件启动：structural（结构设计）| cad（二维制图）| arch（建筑方案）| modeling（三维建模）
npx @building-in-one/bio --profile structural
```

如需长期使用，可全局安装并管理外部插件：

```bash
npm install -g @building-in-one/bio

bio --profile structural          # 启动结构设计工作台 → http://127.0.0.1:5199
bio plugin list                   # 查看已安装的外部用户插件
bio plugin install <npm-package>  # 安装外部插件
```

> 底层 Rust/WASM 引擎已同步发布为 [`@building-in-one/fem-wasm`](https://www.npmjs.com/package/@building-in-one/fem-wasm) 与 [`@building-in-one/draft-wasm`](https://www.npmjs.com/package/@building-in-one/draft-wasm)，均可通过 npm 独立安装使用。

### 从源码本地开发与测试

- **Node.js ≥ 24 LTS**
- **pnpm ≥ 11**（本仓使用 `pnpm workspace`）

```bash
git clone https://github.com/zhuoju36/bio.git && cd bio
pnpm install

pnpm run build         # 全量构建 TS 包与演示服务端产物
pnpm run typecheck     # 严格类型检查 + 品牌/术语/原语/打包边界校验
pnpm test              # 运行全量单元测试（纯契约 + 宿主 + AI + 结构 + CAD + UI）
pnpm run check:ai-tools # 校验 AI 工具手册与注册表（266 工具 / 16 主题）
pnpm run check:legal   # 校验开源许可、第三方声明与发布边界
```

### 从源码启动工作台

```bash
pnpm run demo:plugin   # 最小插件加载示例
pnpm run demo:web      # 启动本地工作台服务 → http://127.0.0.1:5199

# 或使用一站式 CLI（默认三维建模，支持 --profile structural|cad|arch|modeling）
node packages/bio-cli/dist/cli.js --profile structural
```

> 零运行时核心依赖：契约包（`bio-core`、`bio-geo`、`bio-draft`、`bio-solid`、`bio-mesh`）只使用标准 JS/Web API；结构有限元与二维几何 WASM 分别来自姊妹仓 [`fem-rs`](https://github.com/zhuoju36/fem-rs) 与 [`draft-rs`](https://github.com/zhuoju36/draft-rs)。

---

## 仓库结构（`packages/` 下 37 个包）

```text
bio/
├── LICENSE / LICENSE-MIT / LICENSE-APACHE  ← 双许可：MIT OR Apache-2.0
├── NOTICE / DISCLAIMER.md / THIRD_PARTY_LICENSES.md
├── SECURITY.md / PRIVACY.md / CONTRIBUTING.md / CODE_OF_CONDUCT.md
├── docs/                          ← 架构（ARCHITECTURE.md）、设计规范、ADR、AI 工具手册与真机验收
├── native/occt-sidecar/           ← 可选本地原生 OCCT 7.9.1 C++ Sidecar（仅源码，二进制不入库）
├── scripts/                       ← 品牌/术语/Design Token/法律合规/AI 手册/发布校验脚本
├── examples/
│   ├── bio-example-hello-plugin/  ← 最小 @building-in-one/bio-sdk 插件示例
│   └── bio-demo-web/              ← 完整 Web 工作台与本地服务（@building-in-one/bio-server）
└── packages/
    ├── 平台核心与分发
    │   ├── bio-core               ← @building-in-one/bio-core：共享契约与工具接口，零运行时依赖
    │   ├── bio-host               ← Cordis 宿主适配、清单加载与生命周期控制
    │   ├── bio-sdk                ← @building-in-one/bio-sdk：第三方插件唯一依赖入口
    │   ├── bio-bundle             ← Bundle 清单校验、base + addon 解析与 lock 锁定
    │   ├── bio-bundle-arch-scheme ← 官方建筑方案 Bundle 清单
    │   ├── bio-cli                ← @building-in-one/bio 一键启动 CLI 与守护器
    │   ├── bio-updater            ← 受控离线缓存检查更新与快照回滚
    │   ├── bio-settings           ← Schema 驱动三层合并配置服务
    │   ├── bio-i18n               ← 双语词条基础设施与占位符格式化
    │   └── bio-ui                 ← 桌面级工作台外壳、Design Tokens、基础原语与模式组件
    ├── 二维、三维几何与物理内核
    │   ├── bio-draft              ← 二维图纸契约与 backend SPI
    │   ├── bio-geo                ← 三维 ArchDocument 契约、校验与纯几何计算
    │   ├── bio-geo-model          ← 建筑几何存储：原子事务、引用保护与快照撤销
    │   ├── bio-solid              ← 三维 B-Rep 实体内核 SPI 与 OCCT WASM 适配
    │   ├── bio-occt-native        ← 原生 OCCT Sidecar 客户端、线协议与内核适配
    │   ├── bio-mesh / bio-mesh-manifold ← 网格数据契约、OBJ/STL/PLY IO 与 Manifold 布尔减面
    │   ├── bio-sdf                ← libfive WASM 隐式场建树与 Dual Contouring 提网格
    │   └── bio-3dm / bio-gltf     ← Rhino OpenNURBS（.3dm）与 glTF/GLB 交换适配
    ├── 结构建模与有限元求解
    │   ├── bio-struct-analysis    ← 分析模型 IR 契约、截面形状与单元注册表
    │   ├── bio-struct-model       ← 工程模型派生规则、依赖图、轴网生成与撤销栈
    │   ├── bio-struct-from-draft  ← 二维图纸 → 结构模型提取器
    │   ├── bio-struct-orchestrator← 按工况依赖图执行静力/非线性/施工阶段编排
    │   └── bio-struct-solver-femrs← femrs Rust/WASM 求解器适配与结果溯源
    └── 专业与功能插件
        ├── bio-plugin-cad / bio-plugin-cad3d       ← 二维 CAD 与三维 CAD 视口/命令插件
        ├── bio-plugin-struct / workbench / tools   ← 结构 3D 视口、工作台面板与 AI 结构工具
        ├── bio-plugin-struct-multistory            ← 楼层分组与层间位移角
        ├── bio-plugin-steel-design / concrete-design ← 钢结构与混凝土规范验算及 3D 云图插件
        ├── bio-plugin-library-cn / norm-cn         ← 中国材料/截面库与规范计算接口
        ├── bio-plugin-files                        ← 只读工作区文件树浏览器
        └── bio-plugin-ai                           ← 原生 AI 助手（266 工具、规则包、KV-Cache Harness）
```

依赖方向严格保持单向：`sdk → host → core`（以及 `struct-analysis → core`），`bio-plugin-ai` 作为契约消费方与所有专业模型隔离解耦。

---

## 设计原则

每条原则都附带明确的架构否定边界——不能否决方案的原则不是原则：

1. **组合优先于统一** —— 拒绝一个试图服务全部专业的通用大一统模型。
2. **共享服务，不共享模型** —— 统一标识、空间、单位与材料身份；保持各专业领域语义独立。
3. **交换视图，不做真相** —— IFC 与渲染网格都是可重生的派生物，真相在各专业模型与历史日志。
4. **契约优先于实现** —— 平台承诺的是稳定契约与语义，不把插件绑定到具体内核实现。
5. **确定性优先于智能** —— 进入计算书与工程结果的每个数值必须来自确定性求解器，并附带 `inputHash` 溯源。
6. **显式失败优先于静默降级** —— 缺数据、版本不兼容或内核不支持时显式报错，绝不静默补零。

---

## 相关项目

- [`fem-rs`](https://github.com/zhuoju36/fem-rs) —— Rust 结构有限元内核 → WASM → TS
- [`draft-rs`](https://github.com/zhuoju36/draft-rs) —— Rust 二维 DXF/DWG I/O 与几何内核 → WASM
- [`bio-site`](https://github.com/zhuoju36/bio-site) —— BiO 官方网站与双语手册站点

---

## License 与合规

本项目以 **MIT OR Apache-2.0 双许可**分发，您可以**任选其一**（SPDX：`MIT OR Apache-2.0`）：

| 文件 | 内容 |
|---|---|
| [LICENSE](LICENSE) | 双许可说明（选择方式与分发要求）+ MIT 全文 |
| [LICENSE-MIT](LICENSE-MIT) | MIT 逐字副本 |
| [LICENSE-APACHE](LICENSE-APACHE) | Apache License 2.0 全文 |
| [NOTICE](NOTICE) | 版权人、第三方组件、标准化内容与商标声明 |

选 **MIT** 保留版权与许可声明即可；选 **Apache-2.0** 随附其全文、保留 `NOTICE` 中的归属声明，并对修改文件标注修改说明。两种许可均**不提供担保**，使用风险自担（见 [DISCLAIMER.md](DISCLAIMER.md)）。

第三方组件（含 **LGPL-2.1** 的 OCCT / opencascade.js wasm、Apache-2.0 的 `manifold-3d`、MIT 的 `three` / `rhino3dm` / `meshoptimizer` / `cordis`）清单与分发义务见 [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)；双许可决策、DCO 贡献者授权与发布前校验见 [docs/legal/license-decision.md](docs/legal/license-decision.md)。

[`packages/bio-sdf`](packages/bio-sdf) 随包分发 libfive / Eigen（**MPL-2.0**）的预编译 WASM 与 Boost 头文件（BSL-1.0），源文件获取方式、单线程补丁、SHA-256 与重建步骤见 [THIRD_PARTY_LICENSES.md §8](THIRD_PARTY_LICENSES.md) 与 [`packages/bio-sdf/vendor/libfive/SOURCE_OFFER.md`](packages/bio-sdf/vendor/libfive/SOURCE_OFFER.md)。本仓库**不包含**任何现行规范全文，规范数据核查见 [docs/legal/standards-data.md](docs/legal/standards-data.md)。

其他治理文档：[DISCLAIMER.md](DISCLAIMER.md)（工程用途边界）、[PRIVACY.md](PRIVACY.md)（本地优先与无遥测声明）、[SECURITY.md](SECURITY.md)（安全漏洞披露）、[CONTRIBUTING.md](CONTRIBUTING.md)（含 DCO）、[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。

> 合规回归校验：`pnpm run check:legal`（`node scripts/check-legal.mjs`）
