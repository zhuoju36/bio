# 第三方组件与许可证清单（THIRD_PARTY_LICENSES）

> 适用对象：要**分发** BiO 产物的人（打包 demo、做私有部署交付、发布 npm 包），
> 以及升级依赖、审查合规的人。
> 本仓库自身的许可口径见 [`LICENSE`](LICENSE)，许可决策过程见
> [`docs/legal/license-decision.md`](docs/legal/license-decision.md)。
> 免责声明见 [`DISCLAIMER.md`](DISCLAIMER.md)。

---

## 0. 先明确"分发"的边界

本仓库只入库**一份**第三方二进制：`packages/bio-sdf/vendor/libfive/dist/`
下的预编译 wasm 与 Emscripten glue（P226）。它入库是因为消费方不应被要求装
emsdk；代价是 libfive/Eigen 的 MPL-2.0、Boost 的 BSL-1.0 与 Emscripten 的
MIT/UIUC 义务随包生效，见 §1 与 §8。除此之外：

- 其余第三方组件都装在 `node_modules/`（不入库，见 `.gitignore`）；
- 除 `bio-sdf/vendor/libfive/dist/` 外，仓库里没有 `.wasm` 文件
  （`git ls-files` 可验证），OCCT 的 65.8 MB wasm 只在
  `node_modules/opencascade.js/dist/`；
- 因此除 bio-sdf 的 vendor wasm 外，**只是克隆、构建、自己用**不触发再分发
  义务（MIT/Apache/LGPL 的随附义务都针对"向他人提供副本"）。

一旦你**把产物交给别人**（打包 `examples/bio-demo-web` 的静态产物、做交付镜像、
发布 npm 包、把 wasm 复制进自己的发布目录），下表"分发注意"一列就生效。

版本以仓库根的 `pnpm-lock.yaml` 为准。本清单在 2026-11-29（P223）按实际依赖
重写；此前的清单列了 `web-ifc`、`ifcopenshell`、`@thatopen/*`、`@babylonjs/core`
等当时**从未接入**的组件，属于误导，已删除。其中 `web-ifc` 已于 ADR-0058
（BIM 查看套件）**正式接入**，见 §1。

---

## 1. 直接运行时依赖

| 组件 | 版本 | 许可证 | 使用位置 | 分发形态 | 分发注意 |
|---|---|---|---|---|---|
| [`cordis`](https://github.com/cordiverse/cordis) | 4.0.0-rc.13 | **MIT** | `bio-host`、`bio-sdk` 的直接依赖；各 `bio-plugin-*` 的 `peerDependency`（`^4.0.0-rc.13`） | npm 依赖，随安装 | 保留 LICENSE；`4.0.0-rc` 阶段 API 可能变动，见 [ADR-0002](docs/adr/0002-cordis-adapter-layer.md) 适配层 |
| [`@cordisjs/plugin-loader`](https://github.com/cordiverse/cordis) | 1.0.0-rc.9 | **MIT** | `bio-host` | npm 依赖 | 同上；与 cordis 同一上游仓库 |
| [`npm`](https://github.com/npm/cli) | 11.17.0 | **Artistic-2.0** | `bio-updater` 的直接依赖；随桌面 `resources/server` 分发，用于在没有系统 Node/npm 时安装按需套件和外部插件 | npm 依赖；包内自带 bundledDependencies，运行时以 `process.execPath` + `bin/npm-cli.js` 执行 | 保留 npm 及随包依赖的 LICENSE/版权声明；不要把它当作用户环境依赖，见 [`bio-updater` README](packages/bio-updater/README.md) |
| [`electron-updater`](https://github.com/electron-userland/electron-builder/tree/master/packages/electron-updater) | 6.8.11 | **MIT** | `bio-desktop` 的直接依赖；桌面主进程用它读取 `latest*.yml`、下载安装包并退出安装 | npm 依赖；打包进桌面 `app.asar`，随 shell 分发 | 保留 `electron-updater` 及其传递依赖的 LICENSE 文本；不要用服务端 npm 更新覆盖桌面本体 |
| [`cordis` 的传递依赖](https://github.com/cordiverse/cordis)（`@cordisjs/fs` 2.0.0-rc.0、`@cordisjs/fs-node` 0.1.0、`@cordisjs/include` 2.0.0-rc.0、`@cordisjs/loader` 1.0.0-rc.10） | 见左 | **MIT** | cordis 运行时 | npm 依赖 | 打包成单一产物时一并保留版权声明 |
| [`three`](https://github.com/mrdoob/three.js) | 0.187.0 | **MIT** | `examples/bio-demo-web`（三维视口） | npm 依赖，打进前端 bundle | 保留 LICENSE 与版权行（bundle 里通常被 minify 掉，需要在产物中单独放一份许可声明） |
| [`manifold-3d`](https://github.com/elalish/manifold) | 3.5.5 | **Apache-2.0** | `bio-mesh-manifold`（wasm 网格布尔 / 测量） | npm 依赖 + 运行时加载 wasm | 随附 Apache-2.0 全文；标明修改（本仓库不改其源码）；见 §5 |
| [`meshoptimizer`](https://github.com/zeux/meshoptimizer) | 1.3.0 | **MIT** | `bio-mesh-manifold`（减面） | npm 依赖 + wasm | 保留 LICENSE.md |
| [`libfive`](https://github.com/libfive/libfive) | `918387a9220dbac2f7ab32fb35e274c6794439cf` | **MPL-2.0** | `bio-sdf`（f-rep + Dual Contouring 内核） | **预编译 wasm 入库随包分发**（`packages/bio-sdf/vendor/libfive/`） | 随附 MPL 全文（`LICENSE-libfive`）、5 个单线程补丁、源码获取与重建说明；见 §8 |
| [`Eigen`](https://gitlab.com/libeigen/eigen) | 3.4.0 | **MPL-2.0** | libfive 的 header-only 依赖，编进 `bio-sdf` 的 wasm | 同上（无独立文件） | 同 libfive；`LICENSE-libfive` 已覆盖 MPL 全文 |
| [`Boost`](https://www.boost.org) | 1.74.0（headers） | **BSL-1.0** | libfive 的 header-only 依赖（`-idirafter`） | 编进 wasm | 保留版权与 BSL-1.0 全文：`packages/bio-sdf/vendor/libfive/LICENSE-boost` |
| [`Emscripten runtime`](https://github.com/emscripten-core/emscripten) | 4.0.14 | **MIT/UIUC** | wasm runtime + ESM glue | 编进 wasm / 随包 `.mjs` | 保留版权与 MIT 全文：`packages/bio-sdf/vendor/libfive/LICENSE-emscripten` |
| [`rhino3dm`](https://github.com/mcneel/rhino3dm) | 8.35.0 | **MIT** | `bio-3dm`（3dm 读写） | npm 依赖 + wasm | 保留 LICENSE；注意它是 McNeel 的商标，见 §7 |
| [`rhino3dm`（Python / PyPI）](https://pypi.org/project/rhino3dm/) | 8.35.0 | **MIT** | `tools/rhino3dm-sidecar`（3dm 导入的**回退**后端，`/api/geo/import-3dm-path`） | PyPI 依赖，装在 venv（开发约定 `/tmp/bio-3dm-native-venv`），**不入库** | 保留 LICENSE；与 npm 包同一上游、同一商标注意（见 §7）；交付镜像若一并分发 venv 需随附 MIT 文本 |
| [`openNURBS`](https://github.com/mcneel/opennurbs) | tag `v8.35.26251.13001` | **McNeel openNURBS license**（宽松，非 copyleft） | `tools/3dm-sidecar`（3dm 导入的**首选** C++ 后端，静态链接） | 构建脚本按固定 tag shallow clone，**不入库**；可执行文件也不入库 | 分发含 sidecar 的产物时随附 openNURBS `LICENSE` 全文/版权行（“Copyright (c) 1993-2018 Robert McNeel & Associates”）；不修改其源码；见 §10 |
| [`zlib`](https://zlib.net/)（openNURBS 自带子集） | openNURBS 内附（1.1.3 子集） | **zlib license** | `tools/3dm-sidecar`（3dm 网格/位图压缩，静态链接进 sidecar） | 随 openNURBS 源码获取，**不入库** | 保留 zlib 版权与许可文本（已包含在 openNURBS `LICENSE` 中）；见 §10 |
| [`FreeType`](https://freetype.org/)（openNURBS 自带 2.6.3） | 2.6.3 | **FTL / BSD 风格** | openNURBS 的文本/字体支持（Linux 构建会编译；我们的数据路径不使用文字对象） | 随 openNURBS 源码获取，**不入库** | 若产物实际链接了 FreeType 目标文件，随附 FTL 文本；仅构建期使用时不触发再分发义务 |
| [`opencascade.js`](https://github.com/donalffons/opencascade.js)（内含 **OCCT** V7_4_0p1） | 1.1.1 | **LGPL-2.1-only**（上游 OCCT 为 LGPL-2.1 + 附例外条款） | `examples/bio-demo-web`（三维实体内核，`/api/solid/*`） | npm 依赖；运行时从 `dist/` 读取 `opencascade.wasm.js`（330 KB）+ `opencascade.wasm.wasm`（65.8 MB） | **最需要留意的一项**，见 §4 |
| [`OpenCASCADE Technology (OCCT)`](https://github.com/Open-Cascade-SAS/OCCT) | 7.9.1（K2 实测） | **LGPL-2.1 + exception** | `native/occt-sidecar`（原生后端 sidecar，K2） | 构建脚本下载固定 tag 源码，动态链接共享库；仓库不提交源码/二进制 | 见 §4.4；提供源码获取方式与可替换库 |
| [`nlohmann/json`](https://github.com/nlohmann/json) | 3.11.3 | **MIT** | `native/occt-sidecar`（sidecar 线协议） | 单头文件 vendored：`native/occt-sidecar/third_party/nlohmann/` | 保留 `LICENSE.MIT`（版权行） |
| [`Pyodide`](https://github.com/pyodide/pyodide) | 0.27.5（运行时按需加载） | **MPL-2.0** | `bio-plugin-python-sandbox`（AI 隔离 Python WASM 沙箱） | 不入库、不打进 npm 包；运行时从 `~/.bio/runtime/pyodide/` 或 `BIO_PYODIDE_DIR` 加载 | 文件级 copyleft，不传染 BiO 平台；若离线镜像一并分发 Pyodide 资产须随附 MPL-2.0 全文 |

补充事实：

- `manifold-3d@3.5.5` 声明了若干 `peerDependencies`
  （`@gltf-transform/core`、`@gltf-transform/extensions`、`@gltf-transform/functions`、
  `esbuild-wasm`），本仓库的代码**不 import 它们**，属于上游为可选功能留的
  peer 声明；不要把 `@gltf-transform/*` 当成我们的运行时依赖。
- `bio-struct-solver-femrs` **不依赖任何 npm 求解器包**：它面向
  `femrs`（独立仓库，见 §6）的 WASM 产物，按结构化类型调用。
- `npm@11.17.0` 除自身外还随包携带 `bundledDependencies`（各依赖的许可证文本位于
  `packages/bio-updater/node_modules/npm/node_modules/*/LICENSE*` 或对应包的
  `LICENSE` 文件）。桌面安装包会把这些许可文件一起放在
  `resources/server/node_modules/npm` 下；分发时保留该目录内的许可文本。
- `bio-ifc-webifc` 依赖 **`web-ifc@0.0.81`（MPL-2.0）** 做 IFC 解析（ADR-0058）。
  MPL-2.0 是**文件级** copyleft：**不修改** `web-ifc` 自身源码时，本仓库代码
  不必开源；分发产物需随附 MPL-2.0 文本。若修改其源码，须公开被修改的文件。

---

## 2. 审计确认**未使用**的组件（不要加回清单）

| 组件 | 曾出现在旧 NOTICE 的理由（推测） | 审计结论 |
|---|---|---|
| `ifcopenshell`（LGPL-3.0-or-later） | 同上，服务端 IFC 解析候选 | **未接入**，仓库中无引用 |
| `@thatopen/components`、`@thatopen/fragments`（MIT） | web-ifc 之上的视图层 | **未接入** |
| `@babylonjs/core`（Apache-2.0） | 早期三维视图候选 | **未接入**；实际用的是 `three` |
| `earcut`（ISC） | 三角化候选 | **不是依赖**。只有 `bio-struct-from-draft/src/triangulate.ts` 的注释讨论过"引入 earcut/poly2tri 要先投影"，实现是自研的。审计结论写在这里，避免下次又照抄进 NOTICE |

这张表本身就是一条回归约束：`scripts/check-legal.mjs` 不检查第三方版本，
所以**升级/接入依赖时必须手工回来改这两张表**。

---

## 3. 计划中、**尚未接入**的组件

当前为空。libfive 已于 P226 接入并移入 §1/§8；旧清单里"libfive 是候选、
零依赖引用"的说法已过期。

保留本节是给后续接入新组件留位置。新组件真正进入 `package.json` 之前，
不要在 `NOTICE` 里暗示它已使用——旧清单的把戏（列一堆没接入的东西显得
"考虑周全"）会让下游做无谓的许可排查，也会在真正审计时失去可信度。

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

### 4.4 原生 sidecar（K2 → K4 发布包）

`native/occt-sidecar` 走**动态链接**而不是把 OCCT 编进单一产物：

- 构建脚本 `scripts/build-occt-minimal.sh` 从 GitHub codeload 下载固定 tag
  `V7_9_1` 的源码并校验 sha256；仓库不提交源码或二进制；
- sidecar 以共享库方式链接 OCCT（`BUILD_LIBRARY_TYPE=Shared`），安装 RPATH
  同时含 `$ORIGIN/../lib` 与构建时 OCCT 路径；部署方可用自己的 OCCT 构建
  替换 `/opt/occt/lib` 下的库，或用 `-DOpenCASCADE_DIR=…` 重建 sidecar；
- 分发 sidecar 产物时随附上游 `LICENSE_LGPL_21.txt` / `OCCT_LGPL_EXCEPTION.txt`、
  版权声明，以及"源码 tag + 下载地址 + 构建脚本"这套完整配方；
- 未修改 OCCT 源码，因此不触发 §2 的"修改后源码"义务；若将来打补丁，必须
  记录补丁并公开对应源码；
- 协议与构建实测见 [`docs/native-occt-sidecar.md`](docs/native-occt-sidecar.md)。

**K4 发布包把这些义务落进产物**（打包脚本
`native/occt-sidecar/scripts/package-sidecar.mjs`）：

| 义务 | 产物里的落点 |
|---|---|
| LGPL-2.1 全文 | `licenses/OCCT-LGPL-2.1.txt`（缺少时打包失败，不会产出"裸"归档） |
| OCCT 例外条款 | `licenses/OCCT-LGPL-EXCEPTION.txt` |
| 版权/归属声明 | `NOTICE`、`THIRD_PARTY_LICENSES.md`、两份 OCCT 许可原文随包 |
| 源码获取方式 | `SOURCE-OFFER.txt`：tag `V7_9_1` + codeload URL + 源码 sha256 + 三条打包/构建脚本 |
| 允许替换库（§6） | `lib/libTK*.so*` 可整体替换；二进制 RPATH `$ORIGIN/../lib`；替换 ABI 约束写在 `SOURCE-OFFER.txt` |
| 未修改披露 | `SOURCE-OFFER.txt` 明确"未修改 OCCT 源码"；打补丁时必须改这一段并公开补丁 |
| nlohmann/json (MIT) | `licenses/nlohmann-json-MIT.txt`（vendored 单头） |
| 本仓库自身许可 | `LICENSE` / `LICENSE-MIT` / `LICENSE-APACHE` / `NOTICE` 随包 |

清单 `MANIFEST.json` 记录 `occtVersion`、`build.occtSourceUrl`、
`build.occtSourceSha256` 与逐文件 sha256；`SHA256SUMS` 覆盖清单本身。基线、
可复现边界与 npm 发布边界见
[`docs/native-occt-packaging.md`](docs/native-occt-packaging.md)。仓库**不提交**
归档或二进制，`scripts/check-native-packaging.mjs` 会检查这条边界。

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

## 8. MPL-2.0 义务：libfive / Eigen（P226 已触发）

`bio-sdf` 随包分发的 `libfive_sdf.wasm` 静态链接了 libfive（5 个单线程补丁后的
源码）与 Eigen，两者都是 MPL-2.0。MPL 是**文件级** copyleft，不是 LGPL 那种
链接传染，也不比 MIT 松：

| 义务 | 本仓库的做法 | 位置 |
|---|---|---|
| 随附 MPL-2.0 全文 | 逐字全文随包 | `packages/bio-sdf/vendor/libfive/LICENSE-libfive` |
| 标明对 libfive 的修改 | 5 个补丁原文件 + 说明与 SHA-256 | `packages/bio-sdf/vendor/libfive/patches/`、`SOURCE_OFFER.md` §3 |
| 提供 Source Code Form 获取方式 | commit URL + 补丁 + 完整重建脚本 | `packages/bio-sdf/vendor/libfive/SOURCE_OFFER.md` |
| 不追加限制 | libfive/Eigen 保持 MPL-2.0；BiO 的 TS/wrapper 按 MIT OR Apache-2.0 | `packages/bio-sdf/README.md`、`NOTICE` |
| 更大作品可整体分发 | wasm 与 BiO 代码作为 larger work；MPL 文件仍可替换/重建 | `SOURCE_OFFER.md` §7 |

要点：

- **修改过的 MPL 文件必须按 MPL 提供源码**。本仓库 patch 了 libfive 的
  `worker_pool.inl` / `dual.hpp` / `brep.hpp` / `object_pool.inl` /
  `simplex_tree.inl`，所以这 5 个文件的修改版以补丁形式随包公开，任何人可对
  上游 commit 打补丁得到同一棵树。
- **wasm 与源码的对应关系**：`wasm-manifest.json` 记录 wasm 的 SHA-256 与体积；
  `sources.txt` 是 69 个 `.cpp` 的完整清单；`wrapper.cpp` 是 embind 绑定层。
  三者 + 固定版本工具链足以重建同一产物。
- **不要删除** `LICENSE-libfive`、`patches/`、`SOURCE_OFFER.md`。发布 npm 包时
  它们是 `files` 的一部分（`vendor` 目录）。
- Boost（BSL-1.0）与 Emscripten runtime（MIT/UIUC）不是 copyleft，但分发时
  同样要保留版权与许可声明：见 `LICENSE-boost` / `LICENSE-emscripten`。
- **没有链接** Guile（GPL）、Python、libpng、Qt，避免额外许可复杂度。

## 9. 维护方式（升级依赖时照做）

1. 改 `package.json` 依赖 → `pnpm install --offline` → 读 `pnpm-lock.yaml`
   的实际版本；
2. 打开新依赖的 `package.json` 看 `license` 字段，**不要凭印象**；
3. 改本节 §1/§2/§3 的表与根 [`NOTICE`](NOTICE) 的清单（两处必须一致）；
4. 新依赖若是 copyleft（LGPL/MPL/GPL/EPL…），先补专章再合入——不要先合再补；
5. `node scripts/check-legal.mjs` 只校验**根许可口径与文档存在性**，不校验
   第三方版本，所以这一步只能靠人（脚本的局限已写在脚本头注释里）；
6. 改动 `bio-sdf/vendor/libfive` 的 wasm、补丁或构建 flags 时，同步更新
   `wasm-manifest.json`、`SOURCE_OFFER.md` 与 `WRAPPER_VERSION`（缓存键），并
   跑 `pnpm --filter @building-in-one/bio-sdf run check:wasm`。

## 10. openNURBS（`tools/3dm-sidecar`，2026-12-05 接入）

3dm 导入从 Python `rhino3dm` 切到 C++/OpenNURBS 后，本仓库多了一个**可按需构建**
的 native 可执行文件（`tools/3dm-sidecar`）。它不是 npm 依赖，也不入库：

- 源码获取：`tools/3dm-sidecar/build.sh` 按固定 tag
  `v8.35.26251.13001` shallow clone 到 `tools/3dm-sidecar/build/third_party/opennurbs`
  （`.gitignore` 忽略整个 `build/`）；也可用 `-DBIO_3DM_OPENNURBS_SOURCE_DIR=…`
  指向自备源码；
- 链接方式：**静态链接** `opennurbsStatic`（及其自带的 zlib/FreeType 目标），
  产物是单个 `3dm-sidecar`；不采用动态链接，因此没有 LGPL 的“可替换库”义务；
- 许可性质：McNeel openNURBS 是宽松许可（允许商业使用、修改、再分发与静态
  链接；要求保留版权/许可声明、不得暗示 McNeel 背书）。它**不是** copyleft，
  闭源插件/交付镜像可以链接或随附该二进制；
- 分发义务：向他人提供 `3dm-sidecar` 时，随附 openNURBS `LICENSE` 全文与版权
  行（zlib 段落也在这份文本里）。本仓库不提交二进制，所以“克隆即用”不分发；
  真正的交付物（Docker 镜像/安装包）需要把许可文本放进镜像；
- 商标：Rhinoceros / openNURBS 是 Robert McNeel & Associates 的商标；文档与
  响应里只作事实性描述（“解析 .3dm 文件”），不使用其 logo 或暗示官方支持。

可复现边界：tag + `build.sh` + `CMakeLists.txt` 足以重建同一二进制；OpenNURBS
版本号也会写进 sidecar README 的验收记录。若将来打补丁，必须按上游许可在
`SOURCE-OFFER` 类文档里公开补丁与对应源码。
