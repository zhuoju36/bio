# P193 各向同性三角重网格（M5c）

> 状态：**完成（2026-11-29）**；UI 见 [p201-remesh-ui.md](p201-remesh-ui.md)。
> 关联：[p175-mesh-foundation.md](p175-mesh-foundation.md)、[p180-solid-mesh-api.md](p180-solid-mesh-api.md)、[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M5。
> 验收：`packages/bio-mesh/src/remesh.test.ts` + `bio-mesh-manifold/src/remesh.test.ts`（68 tests），HTTP 19 tests。

## 1. 不是 Instant Meshes

实现的是 **各向同性三角重网格**（Botsch–Kobbelt 风格），不是场对齐四边重网格：
- split（>4/3 target）→ collapse（<4/5 target）→ flip（价数趋向 6/4）→ 边界/特征感知切向松弛 → 投影回原网格；
- 30° 二面角识别折痕/尖角并钉住；边界点只沿边界折线；`preserveBoundary` 控制是否允许边界松弛（塌缩始终不做）。

## 2. API

```ts
remeshMesh(mesh, {targetEdgeLength?, iterations?=5, preserveBoundary?=true,
                  projectToSurface?=true, maxTriangles?=2_000_000}): RemeshResult
MeshKernel.remesh(meshId, options): Promise<MeshInfo>  // 新 meshId，源保留
POST /api/mesh/remesh {meshId, targetEdgeLength?, iterations?, preserveBoundary?,
                       projectToSurface?, maxTriangles?} -> {ok, info}
```

## 3. 实测

- 单位立方体 12 tris → target 0.25：**240 tris**，volume **0.99841（-0.16%）**，mean edge 0.2578，manifold，bounds 不变；
- 圆柱 256 tris → target 0.12：**718 tris**，volume **0.77737（-0.86%）**，manifold；
- 圆柱 → target 0.22：210 tris，volume -3.17%（粗目标下各向同性折面内接误差，**warnings 显式**）；
- 4×2 开口平面 → target 0.5：76 tris，边界边 24 条端点 z=0，bounds 不收缩；
- 50×50 平面 5000 → 10000 tris，约 1.1–1.5 s；
- 同输入两次输出逐字节一致；错误路径结构化；
- HTTP：立方体 remesh → mesh-1、12→240 tris、volume 0.998413、manifold；坏参数 400 field、404、maxTriangles 422。

## 4. 限制

- 不做 quad/混合面、voxel remesh、SubD、UV/材质保持、各向异性；
- `faceOfTriangle` 全 0（不保留原 B-Rep 面对应）；
- 粗目标在曲率面必然体积偏小，warnings 不静默；
- 边界边不塌缩（两种 preserveBoundary 模式）。
- UI 已接（p201）：命令/对话框/一条 undo。
