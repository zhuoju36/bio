# BiO —— AI 驱动、开源免费的组合式工程设计平台

> **打破封闭壁垒，让AI真正接入工程设计** — 基于Cordis，将 **3D NURBS/B-Rep 建模、2D CAD 制图、Rust/WASM 结构有限元与 341 工具原生 AI 助手** 装配为一套热插拔工作台。Building in One，让工程设计中的任何专业人士都可以拥有自己的专属AI助理。

**中文** | [English](README.en.md) · [官方网站](https://building-in-one.com/zh/) · [使用手册](https://building-in-one.com/zh/guide/getting-started) · [插件市场](https://building-in-one.com/zh/plugins)

[![npm](https://img.shields.io/npm/v/@building-in-one/bio?color=cb3837&label=npm)](https://www.npmjs.com/package/@building-in-one/bio)
[![license](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D24%20LTS-brightgreen)]()
[![ai-tools](https://img.shields.io/badge/AI%20tools-342%20registered-informational)](docs/ai-tools/index.md)
[![coverage](https://img.shields.io/badge/coverage-90.3%25-yellowgreen)](docs/coverage.md)

<p align="center">
  <img src="https://raw.githubusercontent.com/zhuoju36/bio/main/docs/images/readme/struct-workbench.png" alt="BiO 结构设计工作台" width="100%" />
</p>

---

## ⚡ 10 秒体验（需要 Node.js ≥ 24 LTS）

无需克隆源码或配置复杂环境，一行命令即可在本地启动完整工作台：

```bash
# 免安装直接体验（默认三维建模工作台，自动打开浏览器）
npx @building-in-one/bio

# 按专业切换工作台（Profile）：struct（结构设计）| cad-only（二维制图）| arch-scheme（建筑方案）| modeling（三维建模，默认）
npx @building-in-one/bio --profile struct
```

长期使用可全局安装并管理插件生态：

```bash
npm install -g @building-in-one/bio

bio --profile struct              # 启动本地工作台 → http://127.0.0.1:5199
bio plugin list                   # 查看已安装的外部用户插件
bio plugin install <npm-package>  # 从 npm 安装外部插件
```

> ⚠️ **工程免责声明**：本软件为开源设计辅助工具，**不用于施工图审查、执业签字或竣工验收**；所有计算、规范验算与 AI 输出必须由注册工程师独立复核（全文见 **[DISCLAIMER.md](DISCLAIMER.md)**）。

---

## 为什么选择 BiO？

| 维度 | 传统工程软件 | BiO（Building in One） |
|---|---|---|
| **授权与生态** | 封闭商用、高昂年费、难二次开发 | 开源免费，按需定制你自己的插件和 Bundle |
| **多工作协同** | 多种不同专业软件，割裂的文件导来导去 | **组合式插件架构**（Cordis + `bio-sdk`），按工作流程需求热插拔装配，工作台快速切换 |
| **AI 融合方式** | 外挂聊天框、易产生幻觉、无法撤销 | AI工具原生接入，与界面共享所有操作，自由选择模型|
| **可靠与信任** | 黑盒求解或脆弱脚本 | 100%开源，随时审查或修改源代码 |
| **安装与更新** | 数 GB 安装包、平台绑定 | **`npx` 10 秒启动**、跨平台 Web 工作台、内置自更新与快照回滚 |

---

## 基本工作台（Profile）

<table>
  <tr>
    <td width="50%">
      <img src="https://raw.githubusercontent.com/zhuoju36/bio-site/main/public/images/draft-viewport.png" alt="二维制图工作台" />
      <br /><strong>二维制图（<code>--profile cad-only</code>）</strong><br />
      基于 <code>draft-rs</code> WASM 的二维绘图引擎：对象捕捉、图层编辑、可停靠命令坞（<code>CommandDock</code>）、DXF 双向读写与构件提取。
    </td>
    <td width="50%">
      <img src="https://raw.githubusercontent.com/zhuoju36/bio-site/main/public/images/profile-modeling.png" alt="三维建模工作台" />
      <br /><strong>三维建模（<code>--profile modeling</code>）</strong><br />
      NURBS 曲面、B-Rep 实体（OCCT WASM / 可选原生 Sidecar）、Manifold 网格布尔、libfive SDF，支持 <code>STEP / .3dm / glTF</code>。
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="https://raw.githubusercontent.com/zhuoju36/bio-site/main/public/images/profile-arch-scheme.png" alt="建筑方案工作台" />
      <br /><strong>建筑方案（<code>--profile arch-scheme</code>）</strong><br />
      面向建筑概念推敲的轻量方案工作台，融合体块建模、空间属性检查与对话式 AI 辅助生成。
    </td>
        <td width="50%">
      <img src="https://raw.githubusercontent.com/zhuoju36/bio/main/docs/images/readme/struct-rsa-envelope.png" alt="结构设计工作台：反应谱与组合包络" />
      <br /><strong>结构设计（<code>--profile struct</code>）</strong><br />
      静力/模态/屈曲/反应谱与包络/时程/非线性施工阶段有限元（<code>fem-rs</code>），内置 GB 50017 钢结构与 GB 50010 混凝土 3D D/C 云图验算。
    </td>
  </tr>
</table>

---

## 核心能力一览

| 领域 | 已交付能力 |
|---|---|
| **原生 AI 助手** | **341 条工具 / 23 篇手册**；按 Profile 注入专业规则包；DeepSeek / Kimi 流式适配；KV-Cache 前缀冻结、`<untrusted_context>` 防注入、`/compact` 语义压缩、`/plan` 审阅与一键「撤销本轮」 |
| **插件与自更新体系** | 内置版本检查/一键升级/快照回滚、外部用户插件安装/更新/卸载、`bio plugin` CLI 与设置页按需「发现插件」目录 |
| **二维 CAD 制图** | `bio-draft` + `draft-rs`（WASM）：曲线/圆/弧/多段线/填充、对象捕捉、交点打断、窗口/交叉框选、图层行内编辑、DXF 导入导出 |
| **三维 CAD / 网格 / SDF** | OCCT WASM（与可选原生 OCCT 7.9.1 Sidecar）、NURBS / B-Rep 布尔与抽壳/混接/偏移、Gumball、Manifold 网格布尔与 QuadRemesh、libfive SDF、`STEP / IGES / .3dm / glTF` 交换 |
| **三维视口** | CAD3D / 结构 / BIM 共用用户级背景颜色设置（默认 / 自定义、预设 / 取色器 / hex、即时生效）；浅色背景自动切换图例与 HUD 的明暗对比度，网格 / 坐标轴保留原配色；偏好仅存本机，不写项目文档；支持保存当前视口 PNG 截图（含图例/提示等叠加层，见 [说明](docs/viewport-screenshot.md)） |
| **结构建模与有限元** | 线性静力、重力、模态、屈曲、反应谱、时程、几何非线性、弧长法、P-Δ、线性/非线性施工阶段；桁架/框架（含变截面）/壳/索/体块单元；全局单位换算、解析内力图与结果持久化 |
| **结构规范设计插件** | **钢结构**（`bio-plugin-steel-design`，GB 50017 / JGJ 99）、**混凝土**（`bio-plugin-concrete-design`，GB 50010 / GB 55008 / GB/T 50011 / JGJ 3）、**铝合金**（`bio-plugin-aluminum-design`，GB 50429）与 **木结构**（`bio-plugin-timber-design`，GB 50005）：设计组、覆盖项、3D D/C 利用率云图及 CSV/Markdown/HTML 报告 |

---

## 架构一览

依赖方向严格保持单向（`sdk → host → core`），AI 与各专业插件彼此隔离解耦：

```mermaid
flowchart TB
  UI["工作台 UI (@building-in-one/bio-ui)"] --> Host
  AI["原生 AI 助手 (341 Tools · Undo 对账)"] --> SDK
  Plugins["专业与外部插件 (CAD / 3D / Struct / Steel / Concrete / 社区插件)"] --> SDK["@building-in-one/bio-sdk"]
  SDK --> Host["Cordis 宿主与运行时 (bio-host · bio-settings · bio-updater)"]
  Host --> Core["零依赖契约层 (bio-core · bio-geo · bio-draft · bio-struct-analysis)"]
  Plugins --> Kernels["确定性计算内核 (fem-rs WASM · draft-rs WASM · OCCT · Manifold · libfive)"]
```

---

## 本地源码开发

```bash
git clone https://github.com/zhuoju36/bio.git && cd bio
pnpm install            # 需要 Node.js ≥ 24 LTS 与 pnpm ≥ 11

pnpm run build          # 全量构建 TS 包与演示服务端产物
pnpm run typecheck      # 严格类型检查 + 品牌/术语/原语/打包边界校验
pnpm test               # 运行全量单元测试
pnpm run check:ai-tools # 校验 AI 工具手册与注册表（341 工具 / 23 主题）
pnpm run check:legal    # 校验开源许可、第三方声明与发布边界

pnpm run demo:web       # 启动本地工作台服务 → http://127.0.0.1:5199
```

<details>
<summary><strong>📦 展开查看完整仓库结构（packages/ 下 37 个包）</strong></summary>

```text
bio/
├── LICENSE / LICENSE-MIT / LICENSE-APACHE  ← 双许可：MIT OR Apache-2.0
├── NOTICE / DISCLAIMER.md / THIRD_PARTY_LICENSES.md
├── SECURITY.md / PRIVACY.md / CONTRIBUTING.md / CODE_OF_CONDUCT.md
├── docs/                          ← 架构（ARCHITECTURE.md）、设计规范、ADR、AI 工具手册与真机验收
├── native/occt-sidecar/           ← 可选本地原生 OCCT 7.9.1 C++ Sidecar（仅源码）
├── scripts/                       ← 品牌/术语/Design Token/法律合规/AI 手册/发布校验脚本
├── examples/
│   ├── bio-example-hello-plugin/  ← 最小 @building-in-one/bio-sdk 插件示例
│   └── bio-demo-web/              ← 完整 Web 工作台与本地服务（@building-in-one/bio-server）
└── packages/
    ├── 平台核心与分发
    │   ├── bio-core               ← @building-in-one/bio-core：共享契约与工具接口，零运行时依赖
    │   ├── bio-host               ← Cordis 宿主适配、清单加载与生命周期控制
    │   ├── bio-sdk                ← @building-in-one/bio-sdk：第三方插件唯一依赖入口
    │   ├── bio-bundle / bio-bundle-{cad,modeling,arch-scheme,struct,bim} ← Bundle 清单校验、装配与官方 Base Bundle
    │   ├── bio-bundle-addon-*     ← 官方 Addon Bundle（可选能力，叠加到对应 Base Bundle）
    │   ├── bio-cli                ← @building-in-one/bio 一键启动 CLI、守护器与插件命令
    │   ├── bio-updater            ← 受控检查更新、快照回滚与外部插件管理引擎
    │   ├── bio-settings / bio-i18n / bio-ui ← 三层配置、双语词条与桌面级 UI 组件库
    ├── 二维、三维几何与物理内核
    │   ├── bio-draft              ← 二维图纸契约与 backend SPI
    │   ├── bio-geo / bio-geo-model← 三维 ArchDocument 契约与事务化几何存储
    │   ├── bio-solid / bio-occt-native ← B-Rep 实体内核 SPI、OCCT WASM 与原生 Sidecar
    │   ├── bio-mesh / bio-mesh-manifold ← 网格 IO 与 Manifold 布尔减面
    │   ├── bio-sdf                ← libfive WASM 隐式场建树与 Dual Contouring
    │   └── bio-3dm / bio-gltf     ← Rhino OpenNURBS（.3dm）与 glTF/GLB 交换
    ├── 结构建模与有限元求解
    │   ├── bio-struct-analysis / bio-struct-model ← 分析 IR 契约、v9 结构文档模型（joints 一等实体）与撤销栈（打开只接受 v9，旧格式显式拒绝）
    │   ├── bio-struct-from-draft  ← 二维图纸 → 结构模型提取器
    │   ├── bio-struct-orchestrator← 工况依赖图编排（静力/非线性/施工阶段）
    │   └── bio-struct-solver-femrs← fem-rs Rust/WASM 求解器适配与结果溯源
    └── 专业与功能插件
        ├── bio-plugin-cad / bio-plugin-cad3d         ← 二维 CAD 与三维 CAD 视口插件
        ├── bio-plugin-struct / workbench / tools     ← 结构 3D 视口、工作台与 AI 结构工具
        ├── bio-plugin-struct-multistory              ← 楼层分组与层间位移角
        ├── bio-plugin-steel-design / concrete-design / aluminum-design / timber-design ← 钢结构、混凝土、铝合金与木结构规范验算及 3D D/C 云图
        ├── bio-plugin-library-cn / norm-cn           ← 中国材料/截面库与抗震规范验算
        ├── bio-plugin-files                          ← 只读工作区文件树浏览器
        └── bio-plugin-ai                             ← 原生 AI 助手（341 工具与 KV-Cache Harness）
```

</details>

<details>
<summary><strong>🗺️ 展开查看路线图与真机验收记录（P0–P10+）</strong></summary>

| 阶段 | 内容 | 状态 |
|---|---|---|
| **P0** | 仓库骨架 + 共享契约包（标识/空间/模型/协调/Profile/事件/插件清单） | ✅ |
| **P1** | Cordis 宿主适配层 + 插件装载/热重载 + 事件桥接 + SDK 边界 | ✅ |
| **P2 / P2.5** | 结构模型派生与撤销 + `femrs` WASM 求解 + 3D 视口 + 线性/非线性施工阶段 | ✅ |
| **P3** | IFC 交换框架：Profile + IDS + 投影器 + CI 校验 | ⬜ |
| **P4** | 协调层落地：空间索引 + 跨专业 Checker | ⬜ |
| **P5** | 渲染出图 + 智能体起草计算书 + 端到端演示 | 🟡 进行中 |
| **P6–P10+** | DXF / `.s2k` / `.3dm` / glTF / STEP 交换、钢与混凝土规范插件、3D CAD（OCCT WASM + Sidecar）、`bio-ui` 原语与模式组件、AI 341 工具集、自更新与外部插件生态 | ✅ 已交付 |

完整架构与真机 Chromium 验收日志见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) 与 [`docs/ui-mockups/real/`](docs/ui-mockups/real/)。

「打开 / 导入」的统一文件来源契约（上传 / 本机路径双模、能力检测与路径安全层）见 [`docs/file-io-contract.md`](docs/file-io-contract.md)。

结构工作台 REST API 速查（CRUD 别名、组合生成 / 补算、求解错误码、`BIO_ALLOW_AGENT_SOLVE` 宿主开关）见 [`docs/struct-rest-api.md`](docs/struct-rest-api.md)。

</details>

---

## 相关项目

- [`fem-rs`](https://github.com/zhuoju36/fem-rs)（[`@building-in-one/fem-wasm`](https://www.npmjs.com/package/@building-in-one/fem-wasm)）—— Rust 结构有限元求解内核 → WASM / Native
- [`draft-rs`](https://github.com/zhuoju36/draft-rs)（[`@building-in-one/draft-wasm`](https://www.npmjs.com/package/@building-in-one/draft-wasm)）—— Rust 二维 DXF/DWG I/O 与几何内核 → WASM
- [`bio-site`](https://github.com/zhuoju36/bio-site)（[building-in-one.com](https://building-in-one.com/zh/)）—— BiO 官方网站、双语手册与静态插件目录

---

## License 与合规

本项目以 **MIT OR Apache-2.0** 双许可分发（SPDX：`MIT OR Apache-2.0`），你可以任选其一：

- [LICENSE](LICENSE) · [LICENSE-MIT](LICENSE-MIT) · [LICENSE-APACHE](LICENSE-APACHE) · [NOTICE](NOTICE) · [DISCLAIMER.md](DISCLAIMER.md) · [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)

第三方组件（含 LGPL-2.1 的 OCCT / opencascade.js、Apache-2.0 的 `manifold-3d`、MPL-2.0 的 `libfive` 等）清单与源码获取方式见 [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) 与 [`packages/bio-sdf/vendor/libfive/SOURCE_OFFER.md`](packages/bio-sdf/vendor/libfive/SOURCE_OFFER.md)；本仓库不包含任何现行规范全文（见 [docs/legal/standards-data.md](docs/legal/standards-data.md)）。
