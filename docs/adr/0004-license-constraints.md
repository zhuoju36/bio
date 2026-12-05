# ADR-0004：依赖许可证红线——禁用 xeokit

- **状态**：已接受（**部分被取代**：本文"核心许可 = MIT OR Apache-2.0"部分由
  [ADR-0023](0023-single-mit-license.md) 取代；**依赖许可证红线仍然有效**）
- **日期**：2026-11-18
- **影响**：核心依赖选型、插件生态的闭源可能性

---

## 背景

平台定位为**开源的框架层**，且明确**不要求插件开源**——
设计院可能有带自有算例库、自有规范库的闭源专业插件。

这条定位有一个硬性推论：**核心自身的依赖许可证必须允许闭源插件与之链接。**
若核心被迫采用 copyleft 许可，闭源插件将无法发布。

## 决策

**核心只使用宽松许可的依赖；对 AGPL 类依赖设红线。**

核心许可：~~MIT OR Apache-2.0（双许可，与 `femrs` 一致）~~ → **现为 MIT**（[ADR-0023](0023-single-mit-license.md)）。

### 已核实的许可证现状（2026-11-18）

| 用途 | 选型 | 版本 | 许可 | 结论 |
|---|---|---|---|---|
| IFC 解析（Node / WASM） | `web-ifc` | 0.0.81 | MPL-2.0 | ✅ 文件级 copyleft，未修改即不影响下游；**已于 ADR-0058 接入**（`packages/bio-ifc-webifc`） |
| IFC 解析（Node / 原生） | `ifcopenshell` | 0.9.0 | LGPL-3.0-or-later | ✅ |
| 三维渲染 | `three` | 0.187.0 | MIT | ✅ |
| 3dm 原生解析（sidecar） | `rhino3dm`（Python / PyPI） | 8.35.0 | MIT | ✅ 与 npm 包同一上游（McNeel）；MIT 允许闭源插件链接，见 `THIRD_PARTY_LICENSES.md` §1 |
| 3dm 原生解析（C++ sidecar） | `openNURBS`（McNeel，GitHub） | tag `v8.35.26251.13001` | McNeel openNURBS 许可（宽松；允许静态链接与再分发，需保留许可/版权文本，不得暗示背书） | ✅ `tools/3dm-sidecar` 静态链接；第三方源码不入库、构建时按固定 tag 获取，见 `THIRD_PARTY_LICENSES.md` §1/§10 |
| 三维渲染（备选） | `@babylonjs/core` | 9.37.0 | Apache-2.0 | ✅ |
| IFC 视图组件 | `@thatopen/components` / `@thatopen/fragments` | 3.6.x | MIT | ✅ |
| 有限元 | `femrs`（本机 Rust 内核） | — | MIT（原双许可，见 ADR-0023） | ✅ |
| — | **`@xeokit/xeokit-sdk`** | 2.6.114 | **AGPL-3.0** | ❌ **禁用** |

## 理由

**xeokit 是唯一的雷，且它很诱人。** xeokit 一直是 BIM 圈最常用的渲染 SDK，
文档全、示例多、IFC 集成好。但 npm 上的包是 **AGPL-3.0**：

- AGPL 是**网络copyleft**——不只是"分发要开源"，"通过网络提供服务"也会触发开源义务；
- 核心一旦依赖它，整个平台被迫 AGPL；
- 被迫 AGPL 意味着**闭源专业插件无处可去**，直接违背平台定位。

**MPL-2.0 与 LGPL 是安全的**，但要有清醒认知：
- MPL-2.0 是**文件级** copyleft——只要不修改 `web-ifc` 自身的文件，你的代码不必开源；
  但**修改**了就要公开那些改动的文件；
- LGPL 的动态链接要求：原生库需可被替换（`ifcopenshell` 的 npm 包按此分发，可满足）。

> 纪律：任何新增依赖必须**先查许可证再引入**，并更新本文表格。
>
> 2026-12-05 补记：3dm 解析从 Python `rhino3dm` 切到 C++/OpenNURBS（方案 A）。
> openNURBS 是 McNeel 的宽松许可（非 copyleft），允许静态链接进 sidecar；
> 分发含该二进制的产物时需附 `LICENSE` 文本与版权声明。它自带的 zlib 是
> zlib 许可、FreeType 是 FTL/BSD 风格，均不传染闭源插件。
> "先写代码后补许可证检查"是开源项目最常见的翻车点。

## 被否方案

| 方案 | 否决理由 |
|---|---|
| 用 xeokit，平台转 AGPL | 闭源插件无法存在，违背定位；且 AGPL 的网络条款对"平台提供在线服务"场景同样敏感 |
| 用 xeokit 的商业授权 | 引入商业许可，与"开源框架"定位矛盾；且不能传递给第三方插件作者 |
| 自研渲染 | three.js / Babylon.js 已足够；自研无差异化收益 |

## 后果

**正面**
- 闭源专业插件合法可用，插件生态不受许可限制
- 核心许可宽松（双许可），企业采用门槛低

**负面**
- 失去 xeokit 成熟的 IFC 集成生态，需用 `web-ifc` + `three.js` + `@thatopen/components` 自行组合
- 需要人工审阅每个新依赖的许可证

**中立**
- 平台需要在 README 中明确声明"核心依赖均为宽松许可"，这本身是对使用者的价值

## 关联

- `docs/ARCHITECTURE.md` §6
- `femrs/Cargo.toml`（当时 `license = "MIT OR Apache-2.0"`，是双许可惯例的来源；现已改为 MIT）
