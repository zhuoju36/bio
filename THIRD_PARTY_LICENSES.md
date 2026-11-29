# 第三方组件与许可证清单（THIRD_PARTY_LICENSES）

> 适用对象：要**分发** BiO 产物的人（打包 demo、做私有部署交付、发布 npm 包），
> 以及升级依赖、审查合规的人。
> 本仓库自身的许可口径见 [`LICENSE`](LICENSE)，许可决策过程见
> [`docs/legal/license-decision.md`](docs/legal/license-decision.md)。
> 免责声明见 [`DISCLAIMER.md`](DISCLAIMER.md)。

---

## 0. 先明确"分发"的边界

本仓库**不包含**任何第三方源码或二进制：

- 第三方组件都装在 `node_modules/`（不入库，见 `.gitignore`）；
- 仓库里没有任何 `.wasm` 文件（`git ls-files` 可验证），OCCT 的 65.8 MB wasm
  只在 `node_modules/opencascade.js/dist/`；
- 因此**只是克隆、构建、自己用**，不触发任何再分发义务（MIT/Apache/LGPL 的
  随附义务都针对"向他人提供副本"）。

一旦你**把产物交给别人**（打包 `examples/bio-demo-web` 的静态产物、做交付镜像、
发布 npm 包、把 wasm 复制进自己的发布目录），下表"分发注意"一列就生效。

版本以仓库根的 `pnpm-lock.yaml` 为准。本清单在 2026-11-29（P223）按实际依赖
重写；此前的清单列了 `web-ifc`、`ifcopenshell`、`@thatopen/*`、`@babylonjs/core`
等**从未接入**的组件，属于误导，已删除。

---

## 1. 直接运行时依赖

| 组件 | 版本 | 许可证 | 使用位置 | 分发形态 | 分发注意 |
|---|---|---|---|---|---|
| [`cordis`](https://github.com/cordiverse/cordis) | 4.0.0-rc.13 | **MIT** | `bio-host`、`bio-sdk` 的直接依赖；各 `bio-plugin-*` 的 `peerDependency`（`^4.0.0-rc.13`） | npm 依赖，随安装 | 保留 LICENSE；`4.0.0-rc` 阶段 API 可能变动，见 [ADR-0002](docs/adr/0002-cordis-adapter-layer.md) 适配层 |
| [`@cordisjs/plugin-loader`](https://github.com/cordiverse/cordis) | 1.0.0-rc.9 | **MIT** | `bio-host` | npm 依赖 | 同上；与 cordis 同一上游仓库 |
| [`cordis` 的传递依赖](https://github.com/cordiverse/cordis)（`@cordisjs/fs` 2.0.0-rc.0、`@cordisjs/fs-node` 0.1.0、`@cordisjs/include` 2.0.0-rc.0、`@cordisjs/loader` 1.0.0-rc.10） | 见左 | **MIT** | cordis 运行时 | npm 依赖 | 打包成单一产物时一并保留版权声明 |
| [`three`](https://github.com/mrdoob/three.js) | 0.187.0 | **MIT** | `examples/bio-demo-web`（三维视口） | npm 依赖，打进前端 bundle | 保留 LICENSE 与版权行（bundle 里通常被 minify 掉，需要在产物中单独放一份许可声明） |
| [`manifold-3d`](https://github.com/elalish/manifold) | 3.5.5 | **Apache-2.0** | `bio-mesh-manifold`（wasm 网格布尔 / 测量） | npm 依赖 + 运行时加载 wasm | 随附 Apache-2.0 全文；标明修改（本仓库不改其源码）；见 §5 |
| [`meshoptimizer`](https://github.com/zeux/meshoptimizer) | 1.3.0 | **MIT** | `bio-mesh-manifold`（减面） | npm 依赖 + wasm | 保留 LICENSE.md |
| [`rhino3dm`](https://github.com/mcneel/rhino3dm) | 8.35.0 | **MIT** | `bio-3dm`（3dm 读写） | npm 依赖 + wasm | 保留 LICENSE；注意它是 McNeel 的商标，见 §7 |
| [`opencascade.js`](https://github.com/donalffons/opencascade.js)（内含 **OCCT** V7_4_0p1） | 1.1.1 | **LGPL-2.1-only**（上游 OCCT 为 LGPL-2.1 + 附例外条款） | `examples/bio-demo-web`（三维实体内核，`/api/solid/*`） | npm 依赖；运行时从 `dist/` 读取 `opencascade.wasm.js`（330 KB）+ `opencascade.wasm.wasm`（65.8 MB） | **最需要留意的一项**，见 §4 |

补充事实：

- `manifold-3d@3.5.5` 声明了若干 `peerDependencies`
  （`@gltf-transform/core`、`@gltf-transform/extensions`、`@gltf-transform/functions`、
  `esbuild-wasm`），本仓库的代码**不 import 它们**，属于上游为可选功能留的
  peer 声明；不要把 `@gltf-transform/*` 当成我们的运行时依赖。
- `bio-struct-solver-femrs` **不依赖任何 npm 求解器包**：它面向
  `femrs`（独立仓库，见 §6）的 WASM 产物，按结构化类型调用。

---

## 2. 审计确认**未使用**的组件（不要加回清单）

| 组件 | 曾出现在旧 NOTICE 的理由（推测） | 审计结论 |
|---|---|---|
| `web-ifc`（MPL-2.0） | IFC 交换原计划走 web-ifc | **无任何 package.json 依赖、无代码 import**。IFC 交换仍停在框架阶段（README 路线图 P3 ⬜），接入时再补 |
| `ifcopenshell`（LGPL-3.0-or-later） | 同上，服务端 IFC 解析候选 | **未接入**，仓库中无引用 |
| `@thatopen/components`、`@thatopen/fragments`（MIT） | web-ifc 之上的视图层 | **未接入** |
| `@babylonjs/core`（Apache-2.0） | 早期三维视图候选 | **未接入**；实际用的是 `three` |
| `earcut`（ISC） | 三角化候选 | **不是依赖**。只有 `bio-struct-from-draft/src/triangulate.ts` 的注释讨论过"引入 earcut/poly2tri 要先投影"，实现是自研的。审计结论写在这里，避免下次又照抄进 NOTICE |

这张表本身就是一条回归约束：`scripts/check-legal.mjs` 不检查第三方版本，
所以**升级/接入依赖时必须手工回来改这两张表**。

---

## 3. 计划中、**尚未接入**的组件

| 组件 | 许可证 | 状态 | 接入时必须做的事 |
|---|---|---|---|
| [`libfive`](https://github.com/libfive/libfive) | **MPL-2.0** | 架构讨论中的几何内核候选，**零代码、零依赖引用**（`grep -r libfive` 无命中） | ① 加入 §1 表并写清版本；② 履行 MPL-2.0 的**文件级** copyleft（见 §8）；③ 在 `NOTICE` 与 `README` 的许可段说明；④ 若以 wasm 形式引入，评估 wasm 产物与"源文件"的对应关系（MPL 要求 Cover+Modifications 以源码形式提供） |

在它真正进入 `package.json` 之前，不要在 `NOTICE` 里暗示它是已使用的组件
——旧清单的把戏（列一堆没接入的东西显得"考虑周全"）会让下游做无谓的许可
排查，也会在真正审计时失去可信度。

---

## 4. LGPL 专章：OCCT / `opencascade.js`

这是本仓库唯一一项 **copyleft** 依赖，也是最容易出错的一项。

### 4.1 它是什么

- `opencascade.js@1.1.1` 把 **OpenCascade Technology（OCCT）V7_4_0p1** 编译成
  WebAssembly，并生成 JS 胶水层；npm 包内是 LGPL-2.1 全文
  （`node_modules/opencascade.js/LICENSE`）。
- 上游 OCCT 在 LGPL-2.1 之外**另附一份例外条款**（允许与独立模块链接并分发
  组合产物，涉及静态链接的措辞）。**本文件不转述该条款**——条款文字以其官方
  仓库的 `LICENSE_LGPL_21.txt` / `OCCT_LGPL_EXCEPTION.txt` 为准，本仓库只记录
  "有这份例外、且其解释权在上游与法务"。
- 本仓库的用法：`examples/bio-demo-web/src/solid-loader.ts` 在运行时解析
  `opencascade.js/dist/`，把 `opencascade.wasm.js` 包成 CJS 后 `import`，
  再传入独立的 `.wasm` 二进制；wasm **不是**编进我们自己的 JS bundle。

### 4.2 分发含 OCCT 产物时的义务（按 LGPL-2.1 逐条对照）

| 义务 | 具体做法 | 本仓库现状 |
|---|---|---|
| 随附许可全文 | 产物里放一份 LGPL-2.1 全文（可用 `opencascade.js` 包内的 `LICENSE`） | ⬜ 尚未做（本仓库不分发产物） |
| 保留版权声明 | 保留 OCCT / opencascade.js 的版权与许可声明 | ⬜ 同上 |
| 允许替换库（§6） | 保持 wasm 为**独立、可替换文件**；不要与自研 JS 静态合并成一个不可拆的产物 | ✅ 现有结构就是独立文件 + 运行时读取 |
| 若修改了库，须以 LGPL 提供修改后的源码（§2） | 自建 wasm 构建时，记录构建配置并公开对应源码 | ✅ 未修改；用 `BIO_SOLID_OCCT_DIR` 指向自建构建时才算"修改" |
| 提供源码获取方式 | 在交付物里写明 OCCT / opencascade.js 上游地址与所用版本 | ⬜ 分发时补 |
| 不得追加限制 | 不要把 OCCT 部分放进比 LGPL 更严的条款里 | ✅ 我们对外是 MIT OR Apache-2.0，对 OCCT 部分不追加限制（两种选择的义务都不加到 OCCT 上） |

**结论**：现有架构（独立 wasm 文件 + 运行时加载 + 不修改）在 LGPL 下是
"可替换的独立库"这一最省事的情形；真正的风险点是**打包**——把 65.8 MB wasm
塞进单一 bundle 或做成不可替换的镜像层，会直接冲击 §6 的可替换性要求。

### 4.3 如果将来换成静态链接 / 单文件产物

不要自己猜。两条路：① 保持独立 wasm（推荐，成本最低）；② 走 OCCT 例外条款
并请法务确认——例外允许到什么程度，直接决定是否需要提供目标文件或
relink 机制。

---

## 5. Apache-2.0 专章：`manifold-3d`

- 上游仓库只有 `LICENSE`（Apache-2.0 全文），**没有** `NOTICE` 文件。所以
  Apache-2.0 §4(d) 的"传递上游 NOTICE"义务在本项上不产生额外文件；但我们
  仍在本仓库 `NOTICE` 里列名并保留归属，这是低成本、不会错的做法。
- 我们**不修改**其源码，因此 §4(b) 的"标注已修改"不适用。
- 随附义务：分发产物时附一份 Apache-2.0 全文（或指向
  <https://www.apache.org/licenses/LICENSE-2.0>），并保留版权/归属声明。
- 商标：Apache-2.0 §6 不授予商标权，不得暗示 Manifold 作者背书。
- 与 LGPL 的关系：manifold 是 Apache-2.0、OCCT 是 LGPL-2.1，二者都在
  `examples/bio-demo-web` 里以独立 wasm 使用；**新增组合方式（例如把两者链接
  进同一个 wasm）会改变许可分析**，届时必须重看本章与 §4。

---

## 6. 外部独立项目（不随本仓库发布，不是第三方依赖）

| 项目 | 许可证 | 与本仓库的关系 |
|---|---|---|
| [`femrs`](../femrs)（结构有限元内核） | **MIT**（`../femrs/LICENSE`） | 独立仓库，编出 WASM 后由 `bio-struct-solver-femrs` 按结构化类型调用；**不随本仓库分发** |
| [`draft-rs`](../draft-rs)（DXF/DWG 读取内核） | **MIT**（`../draft-rs/LICENSE`） | 独立仓库；目前只在 `bio-draft` 的集成测试里从 `../draft-rs/pkg/draft_io.js` 读取产物，产品运行时不依赖 |

两者与 OpenSees / AutoCAD 等无代码继承关系（本仓库不使用其源码）。
注意：这两个仓库的 `NOTICE` 目前也写着 "MIT OR Apache-2.0"，但仓库里只有 MIT
全文、没有 `LICENSE-APACHE` 与 SPDX 表达式——属于"声明先于文本"的同一类
缺口。它们要么补齐 Apache-2.0 全文与元数据，要么把 `NOTICE` 收敛为 MIT。
这是**其他仓库的文件所有权**，需各自单开任务处理（口径参考本仓库的
`docs/legal/license-decision.md`）。

---

## 7. 本仓库自己产出的许可文件

| 文件 | 作用 |
|---|---|
| [`LICENSE`](LICENSE) | 双许可说明（任选其一）+ MIT 全文 |
| [`LICENSE-MIT`](LICENSE-MIT) | MIT 逐字副本（供工具/打包识别） |
| [`LICENSE-APACHE`](LICENSE-APACHE) | Apache License 2.0 全文（逐字） |
| [`NOTICE`](NOTICE) | 版权人、第三方组件清单、标准化内容与商标声明 |
| [`DISCLAIMER.md`](DISCLAIMER.md) | 工程用途与 AI 输出的免责声明（不能替代许可条款，但约束使用预期） |
| [`PRIVACY.md`](PRIVACY.md) | 数据落盘位置、AI 外发内容、无遥测的核实结论 |
| [`docs/legal/standards-data.md`](docs/legal/standards-data.md) | 规范数值的来源与版权风险评估 |
| `docs/legal/license-decision.md` | 双许可的决策记录、贡献者授权与发布前清单 |

---

## 8. MPL-2.0 要点（为 libfive 预备，当前未触发）

MPL-2.0 是**文件级** copyleft，比 LGPL 简单也不比 MIT 松：

- 修改过的 MPL 文件（"Covered Software"）必须以 MPL-2.0 提供源码；
- 更大的作品（larger work）可以整体按其他许可分发，但 MPL 文件必须保持可替换、
  且接收方要能拿到那些文件的源码；
- 分发时必须告知接收方如何获取源码（"Source Code Form"）；
- 专利授权与专利报复条款与 Apache-2.0 类似。

对本仓库的含义：**如果只是 import 未修改的 libfive wasm，义务很轻**（保留许可、
提供源码获取方式）；一旦 patch 它的某个源文件，那个文件就必须按 MPL 公开。

---

## 9. 维护方式（升级依赖时照做）

1. 改 `package.json` 依赖 → `pnpm install --offline` → 读 `pnpm-lock.yaml`
   的实际版本；
2. 打开新依赖的 `package.json` 看 `license` 字段，**不要凭印象**；
3. 改本节 §1/§2/§3 的表与根 [`NOTICE`](NOTICE) 的清单（两处必须一致）；
4. 新依赖若是 copyleft（LGPL/MPL/GPL/EPL…），先补专章再合入——不要先合再补；
5. `node scripts/check-legal.mjs` 只校验**根许可口径与文档存在性**，不校验
   第三方版本，所以这一步只能靠人（脚本的局限已写在脚本头注释里）。
