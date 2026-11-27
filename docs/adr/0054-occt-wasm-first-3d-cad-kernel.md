# ADR-0054 三维 CAD 内核：OCCT wasm 优先，原生按需接入

- 状态：已接受（2026-11-27）
- 关联：ADR-0011（CAD 作为 L2 基础专业）、`docs/solid-wasm-benchmark.md`、`docs/p7.17-sap2000-s2k-import.md`
- 取代：SMLib 方案（仅评估过，未落地）

## 1. 背景

draft-rs 只覆盖二维图纸 I/O 与 2D 批量几何；平台需要与它平行的**三维精确 B-Rep 内核**，
用于实体建模、布尔、倒角、抽壳、STEP/IGES 交换、网格化与拾取。

曾评估 NVIDIA SMLib（现 Apache-2.0，`usd-brep`）：
- 优点：许可宽松、USD `BrepArray` 原生、NURBS 质量好；
- 否决原因：**无 wasm 官方构建**（C++ 内核 38.5 MB 源码 + premake/repo.sh + USD 依赖），
  **不带 STEP/IGES**（仍需再包 OCCT），与"先 wasm 可用"的目标冲突。

## 2. 决策

1. **采用 OpenCASCADE（OCCT）** 作为三维 CAD 内核，**wasm 优先**：
   - 运行时用 `opencascade.js`（OCCT 的 Emscripten 移植），固定版本与自定义构建配置；
   - 先接 **wasm 后端**，跑在 Node worker / sidecar；
   - **原生 OCCT sidecar** 作为后续按需后端（大装配、并行布尔、超 2 GB 模型），
     与 wasm 共用同一 `bio-solid` 契约，bio 上层不感知。
2. **不把完整 OCCT 放进浏览器**：wasm 只跑在服务端/worker，浏览器只收网格、边线与拾取 ID。
3. **数据交换优先 STEP/IGES**（OCCT 原生），USD 仅在需要 Omniverse 互通时适配。
4. **许可**：OCCT 为 LGPL-2.1 + exception；原生动态链接可闭源；**wasm 静态链接的
   relink 义务需法务确认**。发布前必须完成合规评审，并把 OCCT 作为独立 wasm 模块分发。
5. **wasm 容量预算（实测）**：opencascade.js 1.1.1 完整构建的 wasm 内存上限为 **2 GB**；
   1×1×1 立方体约 **9.5 KB/件**（裸 BRep，无网格/选择/历史），20 万件实测 1.9 GB。
   应用层按"编辑 ≤5k–10k 体、查看/查询 ≤50k 体"设计降级与预算检查。
   详见 `docs/solid-wasm-benchmark.md`。

## 3. 架构（双后端、同一契约）

```
bio 浏览器（three.js：网格/边线/faceId）
        │
bio Node / sidecar
        │  CBOR / Unix socket（wasm 后端可先跑 Worker）
        ▼
solid-kernel
  ├─ occt-wasm   opencascade.js 自定义构建（单线程，2 GB 预算）
  └─ occt-native 原生 OCCT（后续，按需）
        │
bio-solid 契约：Body / Feature / Tessellation / Query / IO
```

- **wasm 后端**：Node Worker，每个模型独占；显式 dispose；单线程（禁用 TBB 并行）。
- **native 后端**：同一协议，重活切换；崩溃隔离、可重启。
- **契约优先**：先定 `bio-solid`（Body/Feature/Tessellation/Query/IO SPI），
  UI 与文档层只依赖契约，不依赖具体内核。

## 4. 功能范围

**P0（wasm 先做）**：STEP/IGES/STL 导入导出；box/cylinder/cone/sphere；拉伸/旋转/扫掠/放样；
布尔并/差/交；变换/镜像/阵列；BRepMesh 网格化 + faceId/edgeId；包围盒/体积/面积/质心/惯性矩；
射线拾取；有效性/愈合。

**P1**：圆角/倒角/变半径、抽壳/偏移/加厚、修剪/分割/缝合、截面、干涉检查、特征树重算。

**P2**：草图器 + 2D 约束、装配约束、直接建模、从实体提取结构轴网/面（`bio-struct-from-solid`）。

**明确不在内核层**：草图约束求解、装配约束求解、特征历史/参数化、稳定拓扑命名、
网格布尔、结构有限元网格划分——这些由 bio 侧独立层负责。

## 5. 后果

- 正：STEP/IGES 一步到位；wasm 可快速部署、无原生工具链；后续可平滑切原生；生态成熟。
- 负：wasm 单线程/2 GB/性能下降；LGPL wasm 合规需评审；OCCT 构建体积大；
  拓扑命名与特征历史仍需自研。
- 风险：wasm 内存上限与复杂零件（单件可能 100 KB–1 MB+）会显著压缩可用体数；
  必须提供"预算检查 + 切原生"的降级路径。

## 6. 不采用的方案

- 完整 SMLib → wasm：无官方目标、依赖重、无 STEP。
- 仅原生 SMLib/OCCT：无法"先 wasm"。
- 自研 B-Rep 内核：周期与风险不可接受。
