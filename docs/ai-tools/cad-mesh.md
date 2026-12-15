# 三维网格：编辑、布尔/切割/修剪/合并、边线与只读分析

> 网格操作的目标是**文档网格 id**（`ms-*`，见 `cad.list_objects`），不是 B-rep 的 `bodyId`；每个写工具只改一次文档 = 一条 undo，失败零写入，内核原因原文返回。

## 1. 网格从哪来

- `cad.mesh_import`：把 OBJ/STL/PLY（base64，解码后 ≤ 8 MB）导入为**新文档网格**，一条 undo。
- SDF 转出的近似网格（`cad.sdf_to_mesh`）也是文档网格。
- 导入/布尔/切割/合并产生的新对象都会分配 `ms-*`；先 `cad.list_objects` 拿 id，再操作。

网格几何以 `positionsBase64` / `indicesBase64` 存在文档里；内核网格（`mesh-*`）是**按需临时创建**的，工具不会把内核 id 暴露给模型。

## 2. 先选对工具

| 想要 | 用哪个 | 文档结果 |
|---|---|---|
| 测体积/面积/三角数/流形 | `cad.mesh_measure` | 只读 |
| 两个网格并/差/交 | `cad.mesh_boolean` | **新建**一个网格，两个源对象保留 |
| 按比例减面 | `cad.mesh_simplify` | 更新原对象（ratio 0.05–0.95） |
| 修复重复点/退化三角/朝向 | `cad.mesh_repair` | 几何真的变了才更新原对象 |
| 各向同性重网格 | `cad.mesh_remesh` | 更新原对象（边长或目标面数二选一） |
| 四边重网格（quad-dominant） | `cad.mesh_quadremesh` | 更新原对象（目标边长必填；保留 quad 拓扑元数据） |
| 焊接顶点 | `cad.mesh_weld` | 更新原对象 |
| 拆开共享顶点 | `cad.mesh_unweld` | 更新原对象（按角度或指定边） |
| 清理退化/重复/孤立元素 | `cad.mesh_cleanup` | 更新原对象 |
| 统一/翻转法向 | `cad.mesh_normals` | 更新原对象（缺省 `unify`） |
| 补小洞 | `cad.mesh_fill_holes` | 更新原对象（边界环上限 3–4096） |
| 平滑（拉普拉斯/陶宾） | `cad.mesh_smooth` | 更新原对象 |
| 按平面切两半 | `cad.mesh_split` | 原对象被**两个新网格**替换 |
| 按平面/闭合边界修剪 | `cad.mesh_trim` | 更新原对象 |
| 多网格焊成一份 | `cad.mesh_join` | 全部输入被**一个新网格**替换 |
| 提取边界/特征线 | `cad.mesh_extract_edges` | 新建多段线，网格不动 |
| 只看边界边/环 | `cad.mesh_boundary` | 只读 |
| 曲率 / 拔模角 / 统计 / 边分析 | `cad.mesh_curvature` / `cad.mesh_draft` / `cad.mesh_stats` / `cad.mesh_analysis` | 只读 |
| 读原生多边形面表摘要（quad/n-gon/折痕法向） | `cad.mesh_poly_info` | 只读（含能力摘要；可选前 64 面顶点列表） |
| 挤出多边形面（生成四边侧壁） | `cad.mesh_extrude_face` | 更新原对象（一条 undo） |
| 合并相连多边形面 | `cad.mesh_merge_faces` | 更新原对象（一条 undo） |
| 按连通壳/逐面炸开网格 | `cad.mesh_explode` | 原对象被拆出多个网格替换（一条 undo） |
| 劈分多边形面（顶点对或平面） | `cad.mesh_split_face` | 更新原对象（零 T-junction，一条 undo） |
| 四边环切边（Loop Cut） | `cad.mesh_loop_cut` | 更新原对象（一条 undo） |
| 坍缩网格边（Collapse Edge） | `cad.mesh_collapse_edge` | 更新原对象（检查 Link Condition，一条 undo） |
| 导出 OBJ/STL/PLY | `cad.mesh_export` | 只读文档 + 浏览器下载 |

## 3. 编辑族（weld / unweld / cleanup / normals / fill_holes / smooth）

六个工具都直接调用内核编辑并**更新原对象**；统计（焊接顶点数、移除/翻转三角数、补洞数等）来自内核，不补 0。

- `cad.mesh_weld`：`tolerance`（米）、`angleDeg`（0–180）都可选，缺省由内核定。
- `cad.mesh_unweld`：`mode=angle`（用 `angleDeg`）或 `mode=edges`（用内核顶点下标对 `edges`）。**边下标来自内核网格**，不确定时先用 `mode=angle`。
- `cad.mesh_cleanup`：清退化/重复三角、孤立顶点并统一朝向。
- `cad.mesh_normals`：`unify` 统一朝向，`flip` 整体翻转；翻转会改变体积符号，用 `cad.mesh_measure` 核对。
- `cad.mesh_fill_holes`：`maxBoundaryEdges` 限制单个洞的边界边数，避免把外轮廓当洞补上。
- `cad.mesh_smooth`：`method` 缺省 laplacian；`iterations` 1–100；`factor` (0,1]；`preserveBoundary`/`preserveFeatures` 保护边界与特征，`featureAngleDeg` 是特征角阈值。

## 4. 减面、修复、重网格

- `cad.mesh_simplify`：`ratio` 是**保留比例**（0.05–0.95），0.5 = 三角数减半；返回减面前后的三角数。
- `cad.mesh_repair`：焊接重复顶点、去退化三角、统一朝向；返回 `changed`。`changed=false` 时文档没被写，也就没有新的 undo。
- `cad.mesh_remesh`：`targetEdgeLength`（米）或 `targetTriangleCount` 二选一；`iterations` 1–100；两个开关缺省由内核定。返回 warnings 原文。
- `cad.mesh_quadremesh`：`targetEdgeLength` **必填**（米，> 0），生成 quad-dominant 网格（保留 3–6 边面，不丢面）并更新原对象（一条 undo）。`targetQuadCount` 只是对照提示，**不承诺**面数；返回四边/面数、四边覆盖率、边界/非流形边、面积体积偏差、耗时与 warnings。四边形拓扑作为可选的 `quad` 元数据随对象保存（三角渲染不变）；未部署 AutoRemesher wasm 时返回 503 原文，按提示构建/配置 `BIO_QUADREMESH_WASM`，不要重试同一个坏调用。

## 5. 布尔、切割、修剪、合并（会替换/新建对象）

- 布尔：`cad.mesh_boolean` 的 `op` 只接受 `union` / `difference`（a − b）/ `intersection`；idA 与 idB 必须不同。结果写文档为一个**新网格**，两个源对象保留、可继续参与别的运算。
- 切割：`cad.mesh_split` 需要 `plane: {origin, normal}`（米，normal 非零），可 `cap` 封口。原对象被正/负两个新网格替换；平面没穿过网格（一侧为空）会拒绝且零写入。
- 修剪：`cad.mesh_trim` 的 `mode=plane` 用 `plane` + `keepSide`（positive/negative），`mode=boundary` 用闭合折线 `boundary: {points, closed: true}` + `keepInside`。平面模式可 `cap`。
- 合并：`cad.mesh_join` 至少 2 个互不相同的网格，全部输入被一个新网格替换；`tolerance` 是焊接容差（米）。
- 这四个工具内部走“预览 → 应用”：预览不写文档，应用只写一次；应用失败会清掉刚登记的预览，避免过期结果占住后续操作。

## 6. 边线与边界

- `cad.mesh_extract_edges`：把边界边/特征边提取成**文档多段线**（一条 undo），网格不动。`boundary`/`feature` 至少一个为 true，`angleDeg` 是特征角阈值。返回新建多段线 id 与边界/特征边计数。
- `cad.mesh_boundary`：只读，返回边界边数、边界环数与各环顶点数；边下标最多回 12 条（超过标 `edgesTruncated`）。整份环数组不会进入上下文。

## 7. 只读分析

分析工具**不写文档、不占 undo、不产生新网格**，结果缓存在网格会话里供视口着色；工具只回数字与计数，逐顶点/逐面 `values` 与逐段 `segments` 不会进入上下文。

- `cad.mesh_curvature`：`curvature=gaussian`（缺省，单位 1/m²）或 `mean`（1/m）；回 min/max/mean、边界/内部顶点数。
- `cad.mesh_draft`：`direction` 是 `z/-z/x/-x/y/-y`（缺省 z），`toleranceDeg` 0–90；回倒扣/竖直/水平/退化面数。
- `cad.mesh_stats`：顶点/三角/边数、边界/非流形边、面积、有符号体积、包围盒、面积质心、质量属性（质心/惯性矩/水密）；`includeInertia=false` 跳过惯性矩。
- `cad.mesh_analysis`：边界边与非流形边统计（两者都回计数与段数，不回逐段下标）。

## 8. 原生多边形编辑（ADR-0069 M4）

- `cad.mesh_poly_info`：只读读取 `poly` 面表摘要（`faceCount` / `quadCount` / `nGonCount` / `triangleFaceCount` / `polyEdgeCount` / `hasCornerNormals` / `triCacheHash`）与能力摘要；传 `includeFaces: true` 可读取前 64 个面的顶点序列以便定位 `faceIndex` 或边 `[u, v]`。
- `cad.mesh_extrude_face`：`faceIndices`（至少 1 个）+ `distance` 或 `vector`，保留选区内部共享边并生成四边侧壁（一条 undo）。
- `cad.mesh_merge_faces`：`faceIndices`（至少 2 个相连流形面），合并为单一 `3..=N` 边多边形（一条 undo）。
- `cad.mesh_explode`：按未焊合折痕/连通壳（`byFaces: false`）或逐面（`byFaces: true`）拆分为多个独立网格（一条 undo）。
- `cad.mesh_split_face`：`faceIndex` + `vertices: [u, v]` 或 `plane: { origin, normal }`，自动在跨边相邻面插入顶点避免 T-junction（一条 undo）。
- `cad.mesh_loop_cut`：`edge: [u, v]` + `factor`（`(0, 1)`，缺省 `0.5`），沿四边环插入循环切边并在非四边端收口（一条 undo）。
- `cad.mesh_collapse_edge`：`edge: [u, v]` + `keepFactor`（`[0, 1]`，缺省 `0.5`），先验 Link Condition 与重面保护（一条 undo）。

## 9. 导入导出

- `cad.mesh_import`：`format` 只接受 `obj` / `stl` / `ply`；`bytesBase64` 用标准 base64，不带 `data:` 前缀；解码后 ≤ 8 MB。
- `cad.mesh_export`：同样三种格式；触发浏览器下载，只回 `{filename, bytes}`，base64 不进上下文。只读文档、可重复执行。

## 10. 失败与确认口径

- 所有写工具 `impact: reversible`（一条 undo）；`cad.mesh_measure` / `cad.mesh_boundary` / 四个分析工具是 `read`。
- 内核错误（400 参数、422 非流形/操作失败、503 内核不可用）的 message 原文返回；按 error 修参数，不要对同一个坏调用连试三次。
- 目标必须是 `kind=mesh` 的文档对象；传 `bodyId` 或点 id 会在零内核请求时被拒绝。
- 布尔/合并等替换类操作前先 `cad.mesh_measure` 或 `cad.mesh_stats` 留一份基线，操作后用同一条工具对比体积/面积。

## 相关工具（真实名）

cad.mesh_measure、cad.mesh_boolean、cad.mesh_simplify、cad.mesh_repair、cad.mesh_remesh、cad.mesh_quadremesh、cad.mesh_export、cad.mesh_import、cad.mesh_weld、cad.mesh_unweld、cad.mesh_cleanup、cad.mesh_normals、cad.mesh_fill_holes、cad.mesh_smooth、cad.mesh_split、cad.mesh_trim、cad.mesh_join、cad.mesh_extract_edges、cad.mesh_boundary、cad.mesh_curvature、cad.mesh_draft、cad.mesh_stats、cad.mesh_analysis、cad.mesh_poly_info、cad.mesh_extrude_face、cad.mesh_merge_faces、cad.mesh_explode、cad.mesh_split_face、cad.mesh_loop_cut、cad.mesh_collapse_edge
