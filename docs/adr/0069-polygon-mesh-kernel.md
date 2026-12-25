# ADR-0069：多边形网格内核——三角/四边/n-gon 一等公民（自底层支持四边形网格）

- **状态**：已实施（M0a `a23a6d37` + M1 `f5f5d24e` + M2 `1e4ed4e6` + M3 `df1772e8` + M4 本次交付已落地；M0b 原生 `ON_MeshNgonList` 扩展绑定单列后续演进；2026-12-15 回写）
- **日期**：2026-12-13（2026-12-14 对齐 Rhino 细化修订）
- **影响**：`geom-rs` 新增 `geom-poly` crate 与 `geom-sidecar` 的 `mesh.*` 协议；`bio-geo` 文档网格 schema v2（`poly` 面表）；`bio-3dm` 的 3dm 三/四边及 n-gon 读写口径；`bio-mesh` / `bio-mesh-manifold` 的定位（三角代理）；`bio-plugin-cad3d` 视口/子对象选择/网格命令；AI 工具面；`docs/p288-quadremesh-product.md` 的口径升级

---

## 背景

### Rhino 的事实口径

Rhino 的网格对象（openNURBS `ON_Mesh`）里，面是**三角或四边**（`m_F` 每面存 3 或 4 个顶点索引），Rhino 7 起还支持 **n-gon**（`ON_MeshNgonList`）。`QuadRemesh` 产出四边主导网格并作为**真实面**保存；这些面在 3dm 里保真、可选中、可做网格子对象编辑。换言之，Rhino 的四边形不是"三角化后的标签"，而是**一等拓扑**。

### 我们的现状（实测证据）

| 层 | 现状 | 位置 |
|---|---|---|
| 几何内核网格类型 | **纯三角**：`indices: Vec<[u32; 3]>` | `geom-rs/crates/geom-mesh/src/mesh.rs:13` |
| 内核协议 | **没有任何 `mesh.*` op**；只有 `body/brep/curve/surface/shape.*` 与各 `tessellate`（输出三角） | `crates/geom-sidecar/src/*.rs` |
| 网格文档对象 | 三角 `indices` + **可选的 `quad` 元数据**（`faceOffsets`/`faceVertices`，只读） | `bio-geo/src/types.ts:862`、`docs/p288-quadremesh-product.md` |
| 3dm 导入 | 四边面被拆成两个三角，并记 warning「已按 (a,b,c)+(a,c,d) 三角化」；`rhino3dm@8.35.0` JS/WASM 绑定当前未暴露 `mesh.ngons()` / `MeshNgonList` | `bio-3dm/src/import.ts:1164-1181`、`rhino3dm.d.ts` |
| OBJ 导出 | 只写三角 `f a b c` | `bio-mesh/src/io.ts:164-180` |
| 网格编辑 | `bio-mesh`（weld/unweld/cleanup/normals/fill holes/repair/remesh）与 `bio-mesh-manifold`（Manifold：`createMesh/boolean/simplify/remesh/repair`）**全部三角** | `bio-mesh/src/edit.ts`、`bio-mesh-manifold/src/manifold-kernel.ts` |
| QuadRemesh | 外部 AutoRemesher wasm 产出 quad-dominant，但结果仅作**元数据**；几何编辑后拓扑被丢弃 | `docs/p288-quadremesh-product.md` §5 |

结论：**我们只能在"三角网格 + 四边附属标签"这条路上看，不能创建、不能编辑、不能按四边形 IO。** 这与 Rhino 的差异不在 UI，而在**数据结构**——三角网格无法表达"一个四边面被挤出/合并/拆分"。

---

## 决策

### 1. 内核新增 `geom-poly`：面表 + 角属性分离的多边形真拓扑

```text
crates/geom-poly/
  polymesh.rs    PolyMesh {
                   positions,                  // 唯一几何顶点坐标（拓扑共享，Weld/Unweld 不撕裂邻接）
                   face_offsets: Vec<u32>,     // CSR 面偏移，支持任意边数 3..=N（四边即 size=4）
                   face_vertices: Vec<u32>,    // 引用位置顶点索引
                   corner_normals?,            // 可选逐角(loop)法向；支持 Unweld(angle)/折痕而不破坏拓扑连通性
                 }
  halfedge.rs    基于位置顶点的邻接索引（半边）——惰性构建，编辑后重建（先正确，后优化）
  validate.rs    面表合法性：offsets 单调/末项、最小边数 ≥ 3、索引范围、退化面、非流形边、绕序一致性
  tri_cache.rs   耳切（ear clipping）/扇形三角化缓存 + face_of_triangle + 边线/多边形轮廓索引
  edit/          transform / extrude_face / delete_face / merge_faces / split_face / join / explode / weld / unweld / collapse_edge
```

- **面表支持任意 `3..=N` 边**：不设 `3..=6` 人工上限——Rhino 圆柱封盖（8/12/16 边形）或 `MergeFaces` 合并多个共面四边形后自然产生 $N>6$ 多边形；`tri_cache` 对 $N>4$ 面采用耳切法三角剖分，兼容凹多边形与近似共面多边形
- **拓扑顶点与渲染/着色角（Corner）分离**：Rhino 的 `Weld(angle)` / `Unweld(angle)` / `UnweldEdge` 改变的是**折痕法向平滑与显示角顶点拆分**，而不是把相连的拓扑边撕成两条开放边。将拓扑邻接锚在共享位置索引、把折痕/法向（及未来 UV）放到按角（corner / loop）或显式拆分属性上，才能保证 `Unweld` 之后 `ExtrudeFace` / `MergeFaces` / `LoopCut` 仍与 Rhino 行为一致
- **三角缓存派生**：`tri_cache`（渲染/射线/布尔代理）+ `face_of_triangle` 映射回多边形面，与 B-rep 的 `faceOfTriangle` 同口径（仅在输出渲染/Three.js 缓冲时按角法向展开顶点）
- **编辑算子在面表上做**，不经过"三角化 → 编辑 → 再拼"（后者必然丢四边形与 n-gon）

### 2. 编辑算子按 Rhino 命令语义分批实现

- **第一批（M2）**：
  - `transform`（点/边/面子对象移动/旋转/缩放）、`extrude_face`（支持 `FaceNormal`/CPlane/指定向量与是否保留/封底边界语义）、`delete_face`
  - `merge_faces`（相邻/共面多面合并为一个真实三/四/n-gon 面，不受 6 边上限约束）
  - `join` / `explode`（多壳体网格合并为单对象，或按连通壳/未焊合折痕缝拆分为独立网格对象——对齐 Rhino `Join` / `Explode`）
  - `weld(angle)` / `unweld(angle)` / `unweld_edge`（按夹角阈值合并/劈分角法向而不破坏拓扑邻接，同步输出用于视口/导出拆点的 corner 展开规则）
- **第二批（M3）**：`split_face`（按平面/曲线）、`loop_cut`/`knife` 的可行子集、`collapse_edge`、`bridge_edge`（按需求裁剪）
- **一致约束**：每个算子**一条 undo**、编辑后拓扑不变量（Euler、非流形边数、角数匹配）断言、与 Rhino 同命令的对照行

### 3. 渲染与选择：三角渲染 + 多边形线框/拾取

- 视口继续用三角缓存渲染（Rhino 视口同为三角渲染），增加**四边形/n-gon 线框 overlay**
- 面拾取：ray-triangle → `face_of_triangle` → 多边形面；子对象选择（面/边/顶点）与高亮
- 选中面后命令（挤出/删除/合并）作用于面表，不作用于三角

### 4. 布尔与修复：保留 Manifold 三角代理，不承诺布尔后保持四边形

- `bio-mesh-manifold` 仍是布尔/简化/修复后端（三角输入输出）
- 需要四边形时，显式对结果重跑 QuadRemesh（一条独立命令），**不在布尔内部偷偷重网格**
- 与 Rhino 一致：布尔操作也会产生三角/四边混合，四边形不保证

### 5. 文档 schema v2：`poly` 取代 `quad` 元数据

```ts
// bio-geo 网格对象（v2）
{ kind: 'mesh',
  poly: { faceOffsetsBase64, faceVerticesBase64, faceCount, quadCount, nGonCount },
  positionsBase64, indicesBase64, normalsBase64?,   // 三角缓存（由 poly 派生 + hash 校验）
}
```

- 旧 `quad` 元数据自动迁移为 `poly`（两者布局相同，只补 `nGonCount` 与校验）
- 三角缓存与 `poly` 不一致时**拒绝加载并要求重建**，不静默二选一
- 与 P288 的 `GeoMeshQuadDef` 保持字段兼容（`faceOffsetsBase64`/`faceVerticesBase64` 不变）

### 6. IO：3dm / OBJ / PLY 保真往返（区分 openNURBS `ON_Mesh` 模型与当前绑定边界）

Rhino `openNURBS` 的 `ON_Mesh` **并不在面表 `m_F` 里直接存 n-gon**——`m_F` 始终只存三角与四边（`vi[2] == vi[3]` 为三角，`vi[3] != vi[2]` 为四边），而 n-gon（`ON_MeshNgonList`）是覆盖在若干底层 `m_F` 面索引与边界顶点之上的分组层。这决定了 3dm 与 OBJ/PLY 的往返实现方式不同：

- **M0a（现有 `rhino3dm@8.35.0` 可直接落地）**：
  - **3dm 三/四边保真往返**：`bio-3dm` 导入保留第 4 顶点进入 `poly` 面表（不再把四边强拆进三角面表）；导出改用 `MeshFaceList.addTriFace` / `addQuadFace`（按角法向规则保留 `Unweld` 折痕），实现三/四边 `.3dm` 零丢失往返。
  - **OBJ / PLY 全多边形（Tri/Quad/N-gon）往返**：OBJ（`f v1 v2 ... vn`）与 PLY（`property list uchar uint vertex_indices`）原生支持任意 $N \ge 3$ 面，直接按 `poly` 面表保真读写。
- **M0b（3dm `ON_MeshNgonList` 完整往返——需原生/扩展绑定）**：
  - 经核查当前依赖 `rhino3dm@8.35.0`（`rhino3dm.d.ts` 仅暴露了 `ComponentIndexType.MeshNgon` 枚举，**尚未暴露 `mesh.ngons()` / `MeshNgonList` 读写接口**）。
  - 3dm n-gon 完整往返（导出时先把 n-gon 耳切/四边分解写入 `m_F` 并创建 `ON_MeshNgon` 分组；导入时把分组覆盖的底层 `m_F` 面折叠回单一 n-gon 面表记录以避免双份重面）**依赖扩展 `openNURBS` 原生 C++/Rust 绑定或自定义编译 `rhino3dm`**，不作为 M0a 的死锁条件；在 M0a 阶段遇到含 n-gon 的 3dm 若无法通过 JS 绑定读取，须保留底层 `m_F` 三/四边并显式提示“3dm n-gon 分组受限于当前 rhino3dm 绑定暂未还原”。
- **验收**：Rhino 导出的三/四边 `.3dm` 及含 n-gon 的 `.obj`/`.ply` 作为黄金样本，round-trip 后**面数/三边数/四边数/n-gon 数/顶点数/体积面积**与源一致。

### 7. 协议与传输

- `geom-sidecar` 新增 ops：`mesh.create` / `mesh.capture` / `mesh.restore` / `mesh.edit.transform` / `mesh.edit.extrude_face` / …；`mesh.capture` 返回面表（而非纯三角）
- 大网格走 **BIOF 二进制帧**（`--frame`，ADR-0063 阶段二；上游已于 `geom-rs ca556de` 实现，bio 侧真机一致性测试已通过）
- 错误码沿用 sidecar 口径（`invalid-parameter` / `operation-failed` / `mesh-not-found`）

### 8. QuadRemesh 产出口径升级

- 现有 `/api/mesh/quadremesh` 与 `cad.mesh_quadremesh` 的结果从"三角网格 + quad 元数据"升级为**真 `poly` 面表**（主要为 3–4 边面，并与 `3..=N` 通用面表一致）
- 质量报告字段不变（覆盖率/奇异点/边界/面积体积偏差）
- 未部署 wasm 时仍明确 503，不伪造结果

---

## 理由

1. **数据结构决定能力上限**：当前"三角 + 四边标签"结构无法表达面级编辑；改成面表后，挤出/合并/拆分才有正确语义。
2. **与 Rhino 对齐的是语义而非 UI**：Rhino 的关键是"四边是面"，不是"显示四边线框"。面表 + 子对象编辑即对齐核心。
3. **复用现有三角路径，风险可控**：渲染、射线、布尔、修复、三角 IO 全部保留；只需新增三角缓存与映射，不重写渲染管线。
4. **IO 先保真，再谈编辑**：M0 让 Rhino 文件往返不丢面，是后续所有编辑的可验证基础。
5. **布尔后不承诺四边形**是行业共性（Rhino 亦然），显式化比"偷偷重网格"更诚实。

---

## 被否方案

- **继续"三角 + quad 元数据"**：只能看不能改，无法满足"从底层支持四边形"；否。
- **只在 TypeScript 层做四边形编辑**（`bio-mesh` 加一套 quad 拓扑）：渲染/选择/undo/IO 都要重复一套，且与内核（曲面/布尔/射线）脱节；后续每加一个编辑命令都要两套实现；否。
- **直接引入 OpenMesh / Geometry Central FFI**：功能成熟，但 OpenMesh 为 LGPL（ADR-0004 的许可证红线需逐项评估）、Geometry Central 是 C++ 头文件库，绑定与构建成本高；M0–M2 的自研面表已能覆盖"三角/四边/n-gon + 基本编辑"，先自研，若 M3 的 knife/loop 算子成本过高再单独评估 FFI；否（本期）。
- **把三角网格强制转四边形**：形状失真、拓扑不可控，与"保真"目标矛盾；否。
- **在布尔内部强制重网格以保持四边形**：不可控、不可预测、破坏"布尔结果可信"；否。

---

## 后果

### 正面

- Rhino 四边/n-gon 网格**导入保真、可编辑、可导出往返**
- 网格子对象编辑（面/边/顶点）成为可能
- QuadRemesh 从"标签"升级为真实拓扑，与指标/日照/结构等下游的网格输入一致
- 为后续"网格 → SubD/结构提取"留出干净接口

### 代价与风险（如实）

1. **编辑算子是大头**：extrude/delete/merge/join/explode 规则清晰；split/knife/loop cut 复杂，可能跨 2–3 个迭代
2. **`rhino3dm` JS/WASM n-gon 绑定缺失**：`rhino3dm@8.35.0` 当前只暴露 `MeshFaceList`（三/四边），未暴露 `ON_MeshNgonList`；因此 M0 先以 `bio-3dm` 完成三/四边 3dm + 全多边形 OBJ/PLY 往返，3dm n-gon 往返单独放在需要扩展 `openNURBS` 绑定/侧车能力的 M0b
3. **拓扑与角属性分离复杂度**：位置顶点（半边邻接）与角法向/拆分顶点（`Weld`/`Unweld`/渲染缓存）之间必须维护稳定映射，否则 `Unweld` 后做拓扑编辑会退化，或渲染丢失硬边
4. **文档 schema 迁移**：`quad` → `poly`，需迁移测试与"缓存不一致即拒绝"路径
5. **性能**：半边索引在编辑后重建；大网格需增量或延迟构建（M2 后优化）
6. **渲染仍是三角**：四边形/n-gon 只体现在线框/拾取/编辑；这是与 Rhino 一致的取舍，不是缺陷
7. **不承诺**：SubD、Grasshopper、全部 UV/材质管线、Rhino 全部网格命令（按里程碑裁剪）

---

## 路线图与里程碑

| 阶段 | 目标 | 主要交付 | 验收要点 |
|---|---|---|---|
| **M0a（核心模型与已有绑定 IO）** | 面表成为唯一真拓扑并打通三/四边 3dm 与全多边形 OBJ/PLY | `geom-poly`（`PolyMesh` 支持 `3..=N`、拓扑/角属性分离、校验、耳切 `tri_cache`、half-edge）；文档 v2（`poly` + 三角缓存 hash + 旧 `quad` 迁移）；`bio-3dm` 三/四边 3dm 往返；OBJ/PLY 三/四/n-gon 往返 | Rhino 导出的三/四边 3dm 与含 n-gon 的 OBJ/PLY 导入后**面数/四边数/n-gon 数/顶点数/体积面积**与源一致；round-trip 不丢面；旧 `quad` 迁移测试 |
| **M0b（3dm n-gon 补齐，绑定前置）** | 补齐 `.3dm` `ON_MeshNgonList` 保真往返 | 通过扩展 `openNURBS` 原生/Rust 侧车或自定义 `rhino3dm` 暴露 `ON_MeshNgonList`，实现 n-gon 分组折叠导入与剖分+分组导出 | Rhino 7/8 含 n-gon 的 `.3dm` 黄金样本往返后 n-gon 数量与边界顶点环完全一致 |
| **M1（渲染与子对象选择）** | 让四边/多边形面"看得见、选得中" | 多边形/n-gon 线框 overlay；面/边/顶点拾取与高亮（`face_of_triangle` 反查 + corner 拆分渲染同步）；选中集合进入命令上下文 | 点选四边面/n-gon 命中索引正确；n-gon 线框不串面；隐藏/图层过滤与现有三角口径一致 |
| **M2（编辑算子第一批）** | 基础面级与网格级 Rhino 对齐编辑 | `transform`（点/边/面）、`extrude_face`、`delete_face`、`merge_faces`、`join`、`explode`、`weld(angle)`、`unweld(angle)`；每算子一条 undo | 拓扑不变量（Euler、非流形边 0 或明确报错）；`Unweld` 后折痕不撕裂拓扑连通性；与 Rhino 同命令结果对照表 |
| **M3（编辑算子第二批 + 布尔配合）** | 复杂编辑与混合工作流 | `split_face`（平面/曲线）、`loop_cut`/`knife` 的可行子集、`collapse_edge`；布尔后可选 QuadRemesh | 复杂模型编辑后无自交/非流形（或明确拒绝）；布尔结果不被偷偷重网格 |
| **M4（命令面板/AI 工具/文档）** | 端到端可用 | 网格命令与面板、`mesh.*` AI 工具、能力表、Rhino 对照清单、真机验收 | 脚本化真机验收（导入 → 选面 → 挤出 → 导出往返）；AI 可读面表摘要 |

---

## 关联

- [ADR-0004：依赖许可证红线](0004-license-constraints.md)（FFI 选型必须先过许可证）
- [ADR-0011：CAD 编辑是「基础专业」](0011-cad-editing-as-base-profession.md)
- [ADR-0015：客户端插件——界面也归插件](0015-client-side-plugins.md)
- [ADR-0062：3dm 数据级兼容](0062-r5-3dm-blocks-groups-userdata.md)（3dm 读写口径）
- [ADR-0063：几何格式与协议两阶段演进](0063-geom-format-and-protocol-two-stage-evolution.md)（BIOF `--frame` 传输）
- [P288：QuadRemesh 最小可用产品](../archive/deliveries/p288-quadremesh-product.md)（quad 元数据与 wasm 后端）
- [P252：四边重网格选型](../archive/deliveries/p252-quadremesh-decision.md)、[P260：质量探针](../archive/deliveries/p260-quadremesh-spike.md)
