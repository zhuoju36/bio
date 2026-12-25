# P172 曲面对象与内核显示（M3 第一批）

> 状态：**完成（2026-11-28）**
> 关联：[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M3、
> [p170-curves.md](p170-curves.md)、[p171-layers.md](p171-layers.md)。
> 验收：`docs/ui-mockups/real/p172-acceptance.mjs`（42/42）。

## 1. 交付范围

- **文档对象**：拉伸/旋转/放样/扫掠/四边 patch 五种生成曲面 + 既有平面面；
- **内核**：planar/extrude/revolve/loft/sweep/patch 构造、面积、包围盒、网格化；
- **HTTP**：`/api/geo/surface*`（建/网格/释放）、`GET /api/geo/surface-spec?objectId=…`；
- **UI**：拉伸面/旋转面创建（轮廓拾取 + 参数对话框）、放样/扫掠/四边补面创建（分段拾取）、内核网格显示、选择/属性、图层过滤。

**未做**：曲面修剪/未修剪/缝合/偏移/加厚（M4）、内核曲面射线拾取、曲面参与 body 布尔/IO。

## 2. 文档模型（`ArchDocument v2` 扩展）

| kind | 字段 | 校验 |
|---|---|---|
| `extrude-surface` | `profile`(point ids ≥3) / `vector` | 引用存在/点不重复、vector 非零有限 |
| `revolve-surface` | `profile` / `axisOrigin` / `axisDirection` / `angle` | 轴非零、angle ∈ (0,2π] |
| `loft-surface` | `sections`（≥2 截面，每个 ≥3 点、点数一致） | 跨截面点 id 不重复 |
| `sweep-surface` | `profile`(≥3) / `path`(≥2) | 各自去重，允许交叉复用 |
| `patch-surface` | `boundaries`（恰好 4 条，每条 ≥2） | 跨边界点 id 不重复 |
| `planar-surface` | origin/u/v（P169 既有） | 不变 |

- id 仍 `sf-`、共用 `counters.surface`；对象有 `layerId/style`；
- `refsOf` 覆盖全部引用；`documentBounds` 纳入引用点（取景包络，精确 B-Rep 盒以内核为准）；
- `resolveSurfaceGeometry(document, def)` 返回与 `bio-solid` 的 `GeoSurfaceSpec` 同构的纯对象；
  `GET /api/geo/surface-spec?objectId=` 供 UI 原样 `POST /api/geo/surface`。

## 3. 内核（M3）

- `GeoSurfaceKernel`：create/tessellate/dispose（六种 kind 全实现）；
- 实测数字：planar 4×2 面积 8、extrude 4×2×2 面积 40（带端盖 6 面）、
  revolve 矩形绕 Z 180° 面积 125.664（3 面）、loft/patch/sweep 均有真实数字；
- 重载坑：`MakePrism_1(shape,vec,copy,canonize)` 4 参、`MakeRevol_2(face,ax1,angle)`、
  `ThruSections` 3 参、`MakePipe_1` 2 参、`MakeFilling` 10 参、`MakeFace_15` 只认 `TopoDS_Wire`。

## 4. UI（P172）

- 命令：`cad3d.geo.extrude-surface` 拉伸面…（拾取轮廓 → dx/dy/dz）、
  `cad3d.geo.revolve-surface` 旋转面…（拾取轮廓 → 轴 origin/direction + 角度°）、
  `cad3d.geo.loft-surface` 放样面…（两段截面，各 ≥3 点）、
  `cad3d.geo.sweep-surface` 扫掠面…（轮廓 ≥3 点 + 路径 ≥2 点）、
  `cad3d.geo.patch-surface` 四边补面…（4 段边界，每条 ≥2 点）；
  分段拾取 Enter/双击结束本段、Esc 取消整条；角点重合时自动换用同坐标的另一个点（文档层禁止跨边界复用 id）；
- 内核会话（`geo-surface-session.js`）：对每个曲面对象
  `surface-spec → create → tessellate`，按定义哈希缓存；定义变/删除时 dispose+重建；
  文件断开时错误原文进面板，不伪造网格/面积；
- 视口：内核 positions/normals/indices 网格 + edges 边界，选中高亮；点>线>面拾取优先级；
- 图层：隐藏层不画不拾取、锁定层画但不可选并提示；
- 属性：类型（拉伸面/旋转面/…）、轮廓点数、内核面积、内核面数、包围盒、图层、surfaceId。

## 5. 验收数字

- p172 真机 **42/42**（拉伸/旋转）+ **p172b 65/65**（放样/扫掠/补面）：
  拉伸 4×2×2 面积 **40.000 m²**、旋转 180° 面积 **125.664 m²**、
  放样两截面面积 **24.000 m²**、扫掠矩形沿 L 形路径面积 **40.000 m²**（10 面）、
  四边补面 4×2 面积 **8.000 m²**、隐藏/锁定层行为、控制台 0 非预期 error；
- 客户端 130 tests、bio-geo/model + geo-api 87 tests、内核 42 tests（四套）全 0 fail；
- typecheck 0、check:styles 新增 0。

## 6. 已知偏差 / 后续

- 平面面仍用客户端三角形显示（内核会话也支持，后续统一）；
- loft/sweep/patch 创建 UI 已完成；曲面修剪/缝合/偏移/加厚属 M4；
- 曲面内核对象是会话态 `surface-N`，不进文档；文档只存定义，重开重建；
- 椭圆 offset 长度偏低 0.34%、样条 offset 不支持（M2b 内核已如实报 422）；
- 下一步：M2b UI（样条/求交/修剪/偏移的文档化）、M4 B-rep、loft/sweep/patch UI。
