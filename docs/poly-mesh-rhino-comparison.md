# BiO 多边形网格（Polygon Mesh）与 Rhino 对照清单

> 依据 [ADR-0069](adr/0069-polygon-mesh-kernel.md) 编制，汇总当前 BiO（`geom-poly` + `bio-geo` schema v2 + `bio-plugin-cad3d`）在网格模型、IO、编辑算子、命令与 AI 工具上与 Rhino `ON_Mesh` 的对齐情况和明确边界。

## 1. 数据模型与显示架构对照

| 维度 | Rhino (`ON_Mesh`) | BiO (ADR-0069 M0a–M4) | 状态与说明 |
|---|---|---|---|
| 基本面表 | `m_F`（三角/四边）+ `ON_MeshNgonList`（n-gon） | `poly` CSR 面表（原生支持任意 `3..=N` 边） | **已对齐**；不设 `3..=6` 人工上限 |
| 渲染管线 | 底层三角缓冲光栅化 + 真实面边框线框 | `tri_cache`（带 `triCacheHash`）渲染 + `polyEdges` 真边线框覆盖层 | **已对齐**；跳过三角化内部对角线 |
| 折痕法向与顶点拓扑 | `Weld` / `Unweld` 只改法向角（Corner Normal）而不撕裂拓扑边 | `poly.cornerNormalsBase64` + 渲染端按角展开，位置索引保持共享 | **已对齐**；`Unweld` 后 `ExtrudeFace`/`LoopCut` 仍保持流形连通 |
| `.obj` / `.ply` IO | 原生读写 3..=N 边多边形 `f` / `face` | 完整往返（读写 3/4/N-gon 保持面数、顶点数与面积体积） | **已对齐**（M0a） |
| `.3dm` IO | `m_F`（三/四边）+ `ON_MeshNgonList`（n-gon） | **三/四边** 3dm 完整往返；`n-gon` 受限于 `rhino3dm@8.35.0` 未暴露 `ON_MeshNgonList` | **边界明确**：M0a 已完成三/四边往返并显式 warning；3dm n-gon 完整分组保真单列为 **M0b** |

## 2. 命令、Rhino 等价命令与 AI 工具对照表

| 能力类别 | Rhino 命令 | BiO CAD3D 命令 ID | BiO AI 工具 (`cad.*`) | 事务 / 约束说明 |
|---|---|---|---|---|
| 网格查看与摘要 | `What` / Properties | `cad3d.geo.mesh-measure` / 属性面板 | `cad.mesh_poly_info` / `cad.mesh_measure` / `cad.mesh_stats` | 区分显示三角数、多边形面数（quad / n-gon / tri）、多边形边数、折痕法向与 `triCacheHash` |
| 子对象拾取与推拉 | Ctrl+Shift + Gumball | 视口子对象拾取 + Gumball 拖拽 | `cad.select_objects` / `polyMeshEdit` | 按面/边/顶点拾取，拖拽直接移动顶点而不拆裂共享边 |
| 挤出网格面 | `ExtrudeMeshFace` | `cad3d.geo.mesh-extrude-face` | `cad.mesh_extrude_face` | 选区内部共享边保留，外边界生成四边侧壁；一条 undo |
| 删除网格面 | `Delete`（选面时） | `Delete` / `cad3d.delete` | `polyMeshDeletePatch` | 删除选中 3..=N 面片并自动清理孤立顶点 |
| 合并相邻面 | `MergeFaces` | `cad3d.geo.mesh-merge-faces` | `cad.mesh_merge_faces` | 合并流形相邻面为单多边形；内洞或非连通拒绝且零写入；一条 undo |
| 网格合并 | `Join` | `cad3d.geo.mesh-join` / `polyMeshEdit.join` | `cad.mesh_join` | 保留输入 `poly` 面表并在单条 undo 内合成统一多边形网格 |
| 网格炸开 | `Explode` | `cad3d.geo.mesh-explode` | `cad.mesh_explode` | 支持按焊接折痕/连通壳（`byFaces: false`）或逐面（`byFaces: true`）拆出多个网格 |
| 按角度焊接 / 拆痕 | `Weld` / `Unweld` | `cad3d.geo.mesh-weld` / `cad3d.geo.mesh-unweld` | `cad.mesh_weld` / `cad.mesh_unweld` | 支持内核三角形操作与原生 `polyMeshEdit.weld` / `unweld`（写 `cornerNormalsBase64`） |
| 顶点连线劈面 / 平面劈面 | `SplitMeshEdge` / `MeshSplit` | `cad3d.geo.mesh-split-face` | `cad.mesh_split_face` | 按顶点对或剖分平面切割单面，并自动在跨边相邻面插入顶点，零 T-junction |
| 整网刀切 | `MeshSplit` | `polyMeshEdit.knifeCut` | `polyMeshKnifeCutPatch` | 平面贯穿切割保留交线并升边剖分相邻多边形 |
| 环切边 | `InsertEdge` (Edge Loop) | `cad3d.geo.mesh-loop-cut` | `cad.mesh_loop_cut` | 沿四边环顺序追踪对边并在 `factor`（0..1）插入环切边，自动退化收口非四边边界 |
| 边坍缩 | `CollapseMeshEdge` | `cad3d.geo.mesh-collapse-edge` | `cad.mesh_collapse_edge` | 检查 Link Condition 与重复面保护，失败明确拒绝；一条 undo |
| 四边重网格 | `QuadRemesh` | `cad3d.geo.mesh-quadremesh` | `cad.mesh_quadremesh` | 直接写入 schema v2 `poly` 面表（主要为 3–4 边，保留高阶面与 `triCacheHash`） |
| 网格布尔 | `MeshBooleanUnion/Diff/Int` | `cad3d.geo.mesh-boolean` | `cad.mesh_boolean` | 默认不隐式破坏性重网格，诚实产出混合网格；可传显式 `quadRemesh` 后置升级为 schema v2 `poly` |

## 3. 非对齐/不承诺边界清单

1. **SubD（细分曲面）与 Grasshopper**：不在 ADR-0069 范围内。
2. **Rhino 全部 UV 展开与贴图材质编辑器**：当前仅保留角法向 `cornerNormalsBase64`，逐角 UV 编辑留待后续阶段。
3. **`.3dm` 含 n-gon 跨软件往返**：当前受 `rhino3dm@8.35.0` JS/WASM 绑定未暴露 `ON_MeshNgonList` 所限，导出的 `.3dm` 保持标准三/四边 `m_F`；需要 Rhino 7/8 原生 n-gon `.3dm` 分组保真时须完成 **M0b** 扩展绑定或原生侧车桥接。
4. **网格布尔后的四边形保证**：与 Rhino 相同，常规布尔（`cad.mesh_boolean`）不强行宣称保持全四边形；需要四边拓扑时由用户显式执行四边重网格（或传 `quadRemesh`）。
