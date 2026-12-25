# P246 网格 M1：Weld / Unweld / 清理 / 补洞 / 法向 / 边界

> 状态：**完成（M1）**
> 关联：[p240-mesh-subobject.md](p240-mesh-subobject.md)、[p179-mesh-document.md](p179-mesh-document.md)、[p180-solid-mesh-api.md](p180-solid-mesh-api.md)、[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M5/M7。
> 验收：`docs/ui-mockups/real/p246-acceptance.mjs`（64/64，0 pageerror / 0 非预期 console error / 0 原生 dialog）；回归 p240 69/69、p232 67/67、p235 81/81。

## 1. 范围

在 M0（子对象选择 + 面板统计 + `meshEditSelection()`）之上补齐 Rhino 式网格编辑命令：

| 命令 | 语义 | 内核纯函数 |
|---|---|---|
| `mesh.weld` | 按位置 + 法向夹角合并重合顶点（180° = 经典 Weld，30° 保留硬边） | `weldMeshByAngle` |
| `mesh.unweld` | 按二面角拆全部硬边，或只拆当前选中的边 | `unweldMeshByAngle` / `unweldMeshEdges` |
| `mesh.cleanup` | 删除退化/重复三角形与孤立顶点，重算法向 | `cleanupMesh` |
| `mesh.normals unify\|flip` | 统一朝向 / 整体翻转 | `unifyMeshNormals` / `flipMeshNormals` |
| `mesh.fillholes` | 用中心扇形补小边界环（默认上限 64 边） | `fillMeshHoles` |
| `mesh.boundary` | 只读提取边界边/边界环并在视口高亮 | `extractBoundary` |

所有编辑命令统一是 **预览 → 应用 / 取消**：

```
mesh.weld                     # 预览（内核算一遍，不写文档；视口画半透明结果）
mesh.weld angle 30            # 换参数重新预览
mesh.weld apply               # 写文档（一条 undo，对象 id/图层/名称不变）
mesh.weld cancel              # 丢弃预览（零写入；Esc 同效）
```

参数用动词选项而不是位置参数，命令行/别名（`weld` / `unweld` / `cleanup` /
`normals` / `fillholes` / `meshedges`）都能稳定解析；`?mesh.weld` 给出用法与
全部选项。

## 2. 内核（`bio-mesh`）

### 2.1 Weld 按角度

先在位置容差内分桶，再在桶内按**顶点法向**（面法线面积加权）聚类：夹角
≤ `angleDeg` 的点并成一个，超过的保持分离。合并位置取桶内平均，法向最后统一
重算。立方体按面展开（36 顶点）实测：

- `angleDeg=180` → 8 顶点，流形、体积 1；
- `angleDeg=30` → 24 顶点（每个角按三个面留 3 份），硬边保留。

### 2.2 Unweld

沿"非切割边"把三角形并成连通分量，再按分量复制顶点——只有切割边集真正把
表面分开时才产生重复点。角度模式把二面角超阈值的边当切割边；边模式只把用户
选中的边当切割边。**单条内部边在闭合曲面上拆不开是几何事实**（复制端点必然
连带拆掉相邻边），这里不伪造非流形裂缝；要拆下一个面就选它一圈的边。

- 立方体 `unweld angle 30` → 24 顶点 / 24 条边界边（6 个面各自独立）；
- 立方体选顶面 4 条环边 `unweld edges` → 12 顶点 / 8 条边界边；
- 选全部 18 条边 → 36 顶点（12 个三角形各自独立）。

### 2.3 清理 / 法向

- Cleanup 只删"确定是垃圾"的三角形（重复下标 / 零面积 / 顶点集合相同的重复面）
  并 `compactMesh` 掉孤立顶点；**不焊接、不翻面**，避免清理顺手改变设计意图。
- `unify` 复用既有 `orientTriangles`（按共享边定向，闭合分量按体积翻到外侧）；
  `flip` 交换每个三角形后两个顶点并重算法向。验收用**有向体积**证明方向
  （flip 后 -1，unify 后回到 +1），不是只看计数。

### 2.4 补洞

`extractBoundary` 用只被 1 个三角形使用的**有向边**串环；`fillMeshHoles` 对每个
不超过 `maxBoundaryEdges` 的环新增 1 个中心点、按环顺序补 n 个三角形，三角形
`(to, from, center)` 使边界边与新面朝向相反——补完该边恰好 2 个面且朝向一致，
网格重新满足 `isManifold`。缺一个面的立方体（10 三角 / 4 边界边）补 1 洞
（+4 三角）后边界归零、内核体积 1。超过上限的环跳过并计入 `skippedHoles`，
不静默忽略。

### 2.5 SPI / HTTP

`MeshKernel` 新增 6 个方法（全部产生新 id、输入保留；`boundary` 只读）：
`weld` / `unweld` / `cleanup` / `fillHoles` / `normals` / `boundary`。
对应路由：

```
POST /api/mesh/weld        {meshId, tolerance?, angleDeg?}
POST /api/mesh/unweld      {meshId, mode:'angle'|'edges', angleDeg?, edges?}
POST /api/mesh/cleanup     {meshId}
POST /api/mesh/normals     {meshId, mode:'unify'|'flip'}
POST /api/mesh/fill-holes  {meshId, maxBoundaryEdges?}
POST /api/mesh/boundary    {meshId}                # 只读
```

编辑路由成功响应 `{ok:true, info, stats}`，`stats` 是**编辑后**的全量快照
（顶点/三角/边界边/非流形边/流形 + 本次操作计数），客户端不必再 measure 就能
刷新面板。参数错误在 HTTP 边界先判（400 + 精确 field，不装载 wasm），内核纯函数
再判一次（服务非 HTTP 调用方）；两处口径一致。

## 3. 客户端

- `geo-mesh-session`：`previewEdit / applyEdit / clearEdit / editObject /
  boundaryObject` 与便捷入口 `weldObject / unweldObject / cleanupObject /
  normalsObject / fillHolesObject`。预览只把结果读回内存（`pendingEdit`），
  **不写文档**；`applyEdit` 直接把预览时读回的编码写进文档（一次
  `POST /api/geo/update` = 一条 undo）。预览后几何若被别处改过，
  `definitionHash` 失配会清掉 pending 并拒绝应用，避免过期预览覆盖新几何。
- 视口：新增独立的 `bio-geo-mesh-edit-preview` 半透明网格层，只画不拾取；
  文档 `rebuild()` 不清它，由命令层显式清除。
- 命令：`geo-commandoptions` 新增六个命令族（含 short alias），`index.js` 里
  预览/应用/取消/边界提取共用同一组函数；功能区新增「清理」组（焊接/拆分/
  清理/法向/补洞/提取边界）。失败、Esc 取消、换文档都零写入并保留原对象。
- 面板：网格统计新增**边界环**一行（`buildMeshTopology` 串环，与内核
  `extractBoundary` 同口径）；编辑应用后顶点/边/三角/边界边/边界环/流形随
  文档几何立即刷新。

## 4. 实测（p246 64/64）

- 五个夹具网格（36 顶点展开立方体 / 闭合立方体 / 脏立方体 / 缺顶面立方体 /
  法向立方体）+ 一条直线（回归：非网格不受影响）。
- 帮助 `?mesh.weld` / `?mesh.fillholes`；无参预览 → dock 提示行 + 5 个可点击
  选项 + 视口半透明预览 + **undo 深度不变**；角度 30/180 重新预览。
- 应用焊接：undo 深度 +1、面板顶点 36 → 24 → 8、流形 是；`u` 一条 undo 回退。
- 按角度拆分 8 → 24；真实鼠标框选 18 条边 → `mesh.unweld edges` → 36 顶点。
- 清理：删 2 三角（重复 1）+ 孤立顶点 1，面板 14 → 12 三角。
- 法向：flip 后有向体积 -1，unify 后 +1，两次 `u` 回退。
- 补洞：10 → 14 三角、边界边 0、边界环 0、内核体积 1；`u` 回退后 4 / 1。
- 边界提取：高亮 4 条边界边、返回 1 个 4 顶点环、只读（undo 深度不变）。
- 失败：`mesh.weld angle 999` 客户端拒绝、空边集内核客户端拒绝，均零写入。
- Esc 取消预览：pending 清空、预览层消失、文档不变。

## 5. 限制

- 补洞是**中心扇形**：对任意边界环都能闭合，但非星形/严重非平面的洞可能产生
  重叠三角形；这是"补小洞"的工程取舍，大洞仍需手动补面或重网格。
- Unweld 是"沿边集切割"：只有切割边集真正分离表面时才复制顶点；闭合曲面上
  单条内部边不会凭空裂开（见 §2.2）。
- Weld 的角度判定用面积加权顶点法向；极端细长三角形上法向可能抖动，容差 0 时
  只按精确坐标合并。
- Cleanup 不跨面焊接，也不判断自交；法向统一不检查顶点邻域是否圆盘（沿用
  `isManifold` 的边判据）。
- 预览/应用同一时刻只保留一个编辑；切换对象/文档几何变化会清空未应用的预览。
