# P175 网格基础：bio-mesh + manifold + meshoptimizer（M5a）

> 状态：**完成（2026-11-28）**
> 关联：[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M5。
> 验收：`packages/bio-mesh` / `bio-mesh-manifold` 测试（46 tests）。

## 1. 交付

| 包 | 内容 |
|---|---|
| `packages/bio-mesh` | 零依赖契约 + 纯函数：`MeshData`、`MeshKernel` SPI、`mesh-*` 错误、校验、OBJ/STL(ASCII+二进制)/PLY 读写、焊接/去退化/定向/修复、bounds/area/volume/流形判定 |
| `packages/bio-mesh-manifold` | `manifold-3d@3.5.5`（Apache-2.0，wasm 542,744 B）布尔并/差/交 + `meshoptimizer@1.3.0`（MIT）减面 + 修复 + IO + measure |

- 依赖精确锁定；许可写入 `NOTICE` 与包 README。
- 非流形策略：boolean/simplify 先 weld/去退化/定向，仍非流形 → `mesh-not-manifold`，不硬塞给 manifold；
  导入允许非流形入会话并由 `info.manifold` 如实报告，便于先 repair。
- B-rep 接入：`bio-solid.tessellate()` 的 MeshData 与 `bio-mesh` 同构，可直接 `createMesh`（按面展开网格先 repair 焊接）。

## 2. 实测数字

- 两 1 m 立方体（重叠 0.5）：差集 **0.5**、并集 **1.5**、交集 **0.5**（±1e-9）；
- 减面 50%（圆柱）：256 → **128** 三角形，体积相对误差 **0.42%**（<1%）；
- IO 往返：OBJ 193 B / STL 2867 B / PLY 330 B，三角数 12、bbox/体积一致；
- repair（按面展开立方体 36 顶点）：焊接 28、退化 0、翻转 0、边界 0、非流形 0、volume 1；
- 46 tests / 15 suites，0 fail；typecheck 0；check:styles 新增 0。

## 3. 未实现 / 后续

- 孔洞自动填补、重网格/SubD/QuadRemesh、四边/混合网格、UV/材质分组、glTF/3MF、worker 隔离；
- B-rep 精确曲面重建；
- M5b：网格文档对象（MeshDef）+ HTTP + UI（导入/显示/布尔/减面/修复/导出）；
- M6：3dm/DWG/glTF 交换。
