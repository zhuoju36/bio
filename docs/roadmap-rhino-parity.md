# 三维几何对象层路线图（Rhino 对齐）

> 状态：**规划（2026-11-28；M1a/M1b/M2a、P171 图层、M3 曲面第一批已落地；M2b 内核已落地）**
> 关联：[ADR-0054](adr/0054-occt-wasm-first-3d-cad-kernel.md)（OCCT wasm 内核）、
> [p8.1 建筑方案 profile](archive/deliveries/p8.1-arch-scheme-profile.md)（现状与 P168）、
> [ARCHITECTURE.md §8](ARCHITECTURE.md)（总路线图）、
> [struct-roadmap.md](struct-roadmap.md)（完成判据与波次协作的写法）。
>
> 本文件只回答三件事：**目标级别、缺哪些基础、按什么顺序做**。
> 每个里程碑的“做完了没有”以本文的退出验收为准；实现细节在各自的
> `docs/pXXX-*.md` 与验收脚本里，不在这里重复。

---

## 0. 目标、级别与非目标

Rhino 的能力面是 **NURBS/B-rep 内核 + 文档 + 显示 + 交互 + 网格/SubD + 交换**。
本路线图只做建筑方案阶段真正需要的那部分，**不追 Rhino 全功能**。

| 级别 | 能力 | 本路线图 |
|---|---|---|
| L1 查看/交换 | 导入/显示/测量/图层 | 部分（STEP/IGES 已有；3dm 在 M6） |
| **L2 基础建模** | 点/曲线/NURBS 曲面、修剪/连接、B-rep 布尔、变换、保存/撤销/拾取 | **目标（M1–M4）** |
| L3 专业建模 | NURBS 控制点编辑、圆角/混接/偏移/抽壳、曲率/斑马、网格布尔 | 部分（M2–M5 的“基础版”） |
| L4 Rhino 全功能 | SubD、QuadRemesh、块/实例、渲染、Worksession、完整 history/约束 | **非目标** |

**非目标（明确不做）**：Rhino 的完整特征历史/参数化、草图与装配约束求解、
SubD/QuadRemesh、渲染/出图、插件脚本生态、IFC 交换（P3 另立）、
把结构分析模型塞进建筑文档。

**完成判据**（沿用 struct-roadmap 的四条，外加两条）：

1. 契约存在：类型/服务/端点有中文注释解释“为什么”；
2. 有实现：至少一条真实链路跑通（UI → HTTP → worker → 内核），不是 mock；
3. 有测试：覆盖决策点，且断言能真的失败；
4. 有文档：指向实际代码，不指向计划；
5. **有真机验收**：`docs/ui-mockups/real/pXXX-acceptance.mjs` 带数字，0 FAIL；
6. **无回归**：`pnpm test` / `typecheck` / `check:styles` / `check:ai-tools` 全绿。

---

## 1. 现状基线（实测，2026-11-28）

| 项 | 现状 |
|---|---|
| 内核 | `opencascade.js@1.1.1`，wasm 65,864,037 B，加载 ~2.2 s；**4,183 个类 supported / 1,599 个 unsupported** |
| 已暴露 | `create`（box/cylinder/cone/sphere）、`boolean`、`transform`、`tessellate`、`query`（mass/bbox/valid/ray）、`import`（STEP/IGES/BREP）、`export`（STEP/IGES/STL/BREP）、`dispose` |
| 命令 | `cad3d.*` 6 条（立方体/圆柱/清空/适应窗口/导入/导出 STEP） |
| 文档 | **无**建筑文档；body 只在内核会话，刷新即失，STEP 是唯一持久化 |
| 撤销 | **无** |
| 拾取 | **无**；内核 `ray` 只给 `faceId`，tessellate 的 `edges` 没有稳定 id |
| 网格 | 只有 B-rep 三角化 + STL 导出，**没有网格对象/布尔/修复/减面** |
| AI 工具 | `cad3d` 命名空间 **0 个**（P168 计划中） |
| 限额 | 10,000 bodies / 1.5 GB 堆 / 120 s / 导入 64 MB |

**能力盘点**：OCCT 的对口类（`MakeVertex/Edge/Polygon/Wire/Face`、`MakePrism/Revol`、
`ThruSections/Pipe/PipeShell/MakeFilling`、`NurbsConvert`、`Fillet/Chamfer`、
`ThickSolid/Offset`、`Sewing/Splitter/ShapeFix`、`Geom_BSpline*`）都在绿区；
少数类不可用（例如 `GeomAPI_Interpolate` 为红），遇到时用等价类或自定义构建。

---

## 2. 六块基础（不补，任何“Rhino 对齐”都做不成）

| # | 基础 | 现在 | 缺什么 | 首落 |
|---|---|---|---|---|
| F1 | **对象与文档模型** | 无 | 稳定 id、引用图、单位/容差、版本迁移、保存/打开/自动保存 | M1 |
| F2 | **事务 / 撤销 / 历史** | 无 | 一条命令=一个事务；undo/redo；定义重放（不存 B-rep） | M1 |
| F3 | **拾取 / 选择 / 交互** | 无 | 对象/面/边/顶点拾取、框选、选择过滤、Gumball、Osnap、CPlane、命令行 | M1/M7 |
| F4 | **几何契约扩展** | 只有 Body | `ShapeKind`、NURBS 构造/编辑/查询、稳定边面 id、面/边 tessellate | M1–M4 |
| F5 | **显示 / 分析** | 网格+边线 | 等参线、边界环、线框/着色/半透明、曲率/斑马/拔模/剖切 | M3/M7 |
| F6 | **网格子系统** | 仅三角化 | 网格对象、导入导出、布尔、修复、减面、重网格、SubD（后置） | M5 |
| F7 | **交换** | STEP/IGES/STL/BREP | **3dm（openNURBS）**、DWG 3D、OBJ/glTF/PLY | M6 |
| F8 | **稳定拓扑命名/历史** | 无 | 边/面稳定标签与失效回退；生成式曲面的参数重算 | M1 设计，M4 落地 |

---

## 3. 里程碑总览

编号沿用仓库：**P168 保留为“现有实体的 AI 工具面”**（可并行，不阻塞）；
本路线图 M1–M8 对应 **P169–P176**。

| 里程碑 | 主题 | 依赖 | 规模 | 退出验收（摘要） |
|---|---|---|---|---|
| **M1 / P169** | 底座：文档 + 对象 + 撤销 + 拾取 + 点/线/矩形面 | 无 | L（20–30 人日） | p169：坐标/长度/面积数字、undo、引用保护、保存重开 id 稳定 |
| **M2 / P170** | NURBS 曲线：构造、控制点、求交/修剪/连接/偏移 | M1 | L（20–30） | p170：圆周长/弧长、修剪守恒、连接容差、分割数 |
| **M3 / P171** | NURBS 曲面：拉伸/旋转/放样/扫掠/网面/patch、修剪/缝合 | M1、M2 | XL（30–45） | p171：面积公式、缝合 valid、修剪面积、等参线 |
| **M4 / P172** | B-rep 编辑：任意 shape 布尔、圆角/倒角/抽壳/偏移/加厚/截面/修复 | M1、M3 | XL（30–50） | p172：体积守恒、壁厚、圆角半径、截面面积 |
| **M5 / P173** | 网格子系统：对象、B-rep→网格、OBJ/STL/PLY、布尔/修复/减面 | M1 | XL（30–50） | p173：网格体积误差、导入导出往返、减面误差 |
| **M6 / P174** | 交换：3dm 读写、DWG 3D、glTF；图层/块映射 | M1、M5（网格部分） | L–XL（25–40） | p174：往返保留率、bbox 误差、图层/块 |
| **M7 / P175** | Rhino 式交互：Gumball、Osnap、CPlane、命令行、显示模式、分析 | M1–M4 | L（25–40） | p175：捕捉命中率、Gumball 数值、命令别名、斑马/剖切 |
| **M8 / P176** | 几何 AI 工具 + 脚本/API + 批量 | M1–M3 | M（10–20） | p176：工具表、AI 建线/面、删除需确认、脚本用例 |

> 进度（2026-11-29）：**M1–M8 核心链路均已落地**。
> M1a（p169 61/61）、M1b 内核 + M2a 曲线（p170 58/58）、
> P171 图层（41/41）、M2b 曲线编辑内核（样条/求交/分割/修剪/偏移）、
> M3 曲面第一批（[p172-surfaces.md](archive/deliveries/p172-surfaces.md)，42/42）已落地。
> M2b UI（偏移/修剪/分割/求交）已完成（p174 54/54）；M5a 网格基础已完成（[p175-mesh-foundation.md](archive/deliveries/p175-mesh-foundation.md)，46 tests）；
> M4 B-rep 内核（[p178-brep.md](archive/deliveries/p178-brep.md)）与 M5b 网格文档层（[p179-mesh-document.md](archive/deliveries/p179-mesh-document.md)）已完成内核/文档层；M4/M5 的 HTTP 路由已完成（[p180-solid-mesh-api.md](archive/deliveries/p180-solid-mesh-api.md)）；M4 内核+UI（[p181-brep-ui.md](archive/deliveries/p181-brep-ui.md)）、M5b 网格 UI、M6 3dm 库（[p182-3dm.md](archive/deliveries/p182-3dm.md)）已完成；M6 3dm（[p182-3dm.md](archive/deliveries/p182-3dm.md)）、M7 交互（[p184-interaction.md](archive/deliveries/p184-interaction.md)，79/79）、M8 AI 工具/脚本（[p185-ai-script.md](archive/deliveries/p185-ai-script.md)，63/63）、M7 CPlane/命令行（[p186-cplane.md](archive/deliveries/p186-cplane.md)，85/85）已完成。
> **剩余明确缺口**：M6 的 DWG 3D（无许可库）/3MF；SubD（可选）；控制点阶段 A（[p205-controlpoints-a.md](archive/deliveries/p205-controlpoints-a.md)，100/100）、剪贴板（[p210-clipboard.md](archive/deliveries/p210-clipboard.md)，76/76）、镜像/阵列（[p211-mirror-array.md](archive/deliveries/p211-mirror-array.md)，56/56）、编组/命名视图（[p212-group-views.md](archive/deliveries/p212-group-views.md)，86/86）已完成；真 NURBS 曲线内核/文档/UI（[p207-nurbs-kernel.md](archive/deliveries/p207-nurbs-kernel.md)、[p208-nurbs-doc.md](archive/deliveries/p208-nurbs-doc.md)、[p209-nurbs-ui.md](archive/deliveries/p209-nurbs-ui.md)，72/72）已完成；曲面控制点受 OCCT 绑定限制。
> Gumball 第二版（[p195-gumball2.md](archive/deliveries/p195-gumball2.md)，55/55）、Osnap 全类型（[p197-osnap2.md](archive/deliveries/p197-osnap2.md)，57/57）、CPlane 三点/命名（[p198-cplane2.md](archive/deliveries/p198-cplane2.md)，60/60）、命令行第二版（[p199-commandline2.md](archive/deliveries/p199-commandline2.md)，74/74）、选择过滤器/隐藏隔离/子对象（[p200-selection2.md](archive/deliveries/p200-selection2.md)，93/93）已完成。
> M5c 各向同性重网格（[p193-remesh.md](archive/deliveries/p193-remesh.md)、[p201-remesh-ui.md](archive/deliveries/p201-remesh-ui.md)）与 M8 AI 工具阶段 1/2/3（[p194-ai-tools-phase1.md](archive/deliveries/p194-ai-tools-phase1.md) 29、[p202-ai-tools-phase2.md](archive/deliveries/p202-ai-tools-phase2.md) 43、[p203-ai-tools-phase3.md](archive/deliveries/p203-ai-tools-phase3.md) 52 工具）与**真实模型端到端**（[p204-ai-e2e.md](archive/deliveries/p204-ai-e2e.md)，DeepSeek 建线/读回填 13/13）已完成。
> M3 曲面缝合/按平面修剪（[p191-surface-edit.md](archive/deliveries/p191-surface-edit.md)、[p192-surface-edit-ui.md](archive/deliveries/p192-surface-edit-ui.md)，69/69）已完成；
> S3 按曲线修剪 / Join / Untrim（[p244-surface-trim.md](archive/deliveries/p244-surface-trim.md)，56/56）已完成；M1–M8 主链路全部收口。
> S4 高级曲面编辑（[p257-surface-advanced.md](archive/deliveries/p257-surface-advanced.md)）已落地 OffsetSrf / Shell / Flip / EdgeSrf / Rebuild / 接缝检查；NetworkSrf 由 [p274-network-surface.md](archive/deliveries/p274-network-surface.md) 原生落地；BlendSrf / FilletSrf / MatchSrf 只登记 native-only 能力契约，未伪造。
> S5 曲面控制网/分析（[p258-surface-net.md](archive/deliveries/p258-surface-net.md)）已落地原生控制网（读/显示/极点拖动/SetPole/重建未修剪面）与只读分析（曲率/拔模角/断面/面积体积）；无 sidecar binary 时明确禁用并显示原因，控制网不写文档。
> M2b 连接/投影已完成（[p190-join-project.md](archive/deliveries/p190-join-project.md)，43/43）。
> glTF/GLB（[p187-gltf.md](archive/deliveries/p187-gltf.md)）、M7 分析/显示（[p188-analysis.md](archive/deliveries/p188-analysis.md)，77/77）、M8 客户端 AI 工具（[p189-ai-client-tools.md](archive/deliveries/p189-ai-client-tools.md)，67/67）已完成。

```
M1 底座 ──┬─ M2 曲线 ── M3 曲面 ── M4 B-rep
           ├─ M5 网格 ── M6 交换(3dm/DWG/glTF)
           └─ M7 交互（M1 后即可起步，M3/M4 完成后收口）
                     M8 AI/脚本（M1–M3 后并行）
P168（现有实体 AI 工具，可选并行）
```

**关键顺序理由**：M1 的文档/撤销/拾取是公共分母；M2 是 M3 的输入（放样/扫掠要曲线）；
M4 的圆角/抽壳依赖 M3 的曲面；M5/M6 与 M2–M4 文件不重叠，可并行；M7 的捕捉/CPlane
只依赖 M1，Gumball/分析收口依赖 M3/M4。

---

## 4. 各里程碑

### M1 / P169 底座 + 点 + 线 + 矩形面（M1a ✅ / M1b 内核 ✅）

**目标**：让几何对象“存得住、选得中、改得回、传得走”。

**交付物**
- 新包 `packages/bio-geo`（纯契约 + 纯函数，零 DOM）：`PointDef / CurveDef / SurfaceDef /
  BrepDef / MeshDef`、`GeoObjectId`、单位/容差常量、校验器、引用图查询。
- 新包 `packages/bio-geo-model`（文档/store）：`ArchDocument v0.1`、
  `GeoStore`（CRUD + 事务 + 撤销）、`open/save`（JSON）、版本迁移。
- `bio-solid` 契约扩展：`ShapeKind`、`GeoKernel` 的
  `createPoint/createCurve/createSurface/tessellateShape/queryShape/rayShape`；
  worker 新 operation：`makeVertex / makeEdge / makePolygon / makeWire / makeFace`
  （全部绿区，只接线）。
- 服务端 `/api/geo/*`：`list / create / update / delete / query / tessellate / ray`，
  统一 `{ok}` / `{ok:false,error:{code,message,field}}`；写操作原子事务。
- 客户端：点/直线/多段线/矩形面 4 条命令；对象列表（左栏）+ 属性面板；
  对象/面拾取与高亮；点显示、线显示、面网格+边界。
- 保存/打开：工作区 `project.json`（建筑文档段），自动保存；重开后对象 id 与引用不变。

**验收数字（p169）**
- 点 `(1.234567, -2, 3)` 保存→重开坐标误差 `< 1e-9`；
- 直线长 `3.5 m` 误差 `< 1e-9`；矩形 `4×2 m` 面积 `8.000000 m²` 误差 `< 1e-6`；
- 移动点后引用它的线端点同步；撤销一次全回退、重做一次全恢复；
- 删除被引用的点 → `409 geo-in-use` 且文档零写入；
- 拾取：点击线的命中率 100%（10 个屏幕点）、面拾取 `faceId` 正确；
- 保存/打开后对象数、id、引用、分组、颜色一致；
- 控制台 0 非预期 error；全量测试/typecheck/styles 全绿。

**不做**：圆/弧/样条（M2）、曲面生成（M3）、任意 B-rep 编辑（M4）、网格对象（M5）。

### M2 / P170 NURBS 曲线

**目标**：曲线族 + 编辑 + 求交/修剪/连接/偏移，达到 Rhino 的“基础曲线操作”。

**交付物**
- 类型：直线、多段线、圆、三点弧、椭圆、拟合样条（`GeomAPI_PointsToBSpline`；
  `GeomAPI_Interpolate` 为红，需自定义构建或改用逼近——M2 先做逼近并记录偏差）。
- 编辑：控制点/拟合点拖拽、端点、半径/角度、反向、闭合/断开、重建；
- 运算：曲线-曲线求交、曲线-曲面求交、投影、修剪/分割/连接、偏移（2D/3D）、圆角/混接（基础版）；
- 查询：长度、`pointAt(t)`、`tangentAt(t)`、曲率、包围盒、平面/闭合/有效、引用；
- 显示：线框 + 控制点 + 曲率梳（可选）。
- 从实体边提取曲线（faceId/edgeId 稳定化在 M1 已具备）。

**验收数字（p170）**
- 圆 `r=2` 周长 `12.566370614 m` 误差 `< 1e-6`；三点弧长与解析值误差 `< 1e-6`；
- 修剪后两段长度和 = 原长（误差 `< 1e-6`）；连接端点距离 `< 1e-6`；
- 曲线-曲线求交：两圆交点数 2，交点坐标误差 `< 1e-6`；
- 偏移 `0.5 m` 后，直线/圆长度与理论值误差 `< 1e-6`；
- 控制点移动后曲率最大值变化可复现，撤销一次恢复。

**不做**：NURBS 升阶/降阶的完整 UI、G2 混接、曲线布尔（Rhino 也没有独立曲线布尔）。

### M3 / P171 NURBS 曲面

**目标**：Rhino 的曲面生成与修剪/缝合基础。

**交付物**
- 生成：平面（三点/矩形/多边形）、拉伸面、旋转面、放样（≥2 截面）、
  扫掠（profile+path，单/双轨基础版）、网面（2×2）、四边 patch（`MakeFilling`）；
- 从实体面提取曲面；
- 编辑：改输入重生成、修剪/未修剪、按曲线/平面分割、连接/缝合（`Sewing`）、翻转法向；
- 查询：面积、`pointAt(u,v)`、`normalAt(u,v)`、边界环、平面/闭合/有效、引用；
- 显示：网格 + 边界 + 等参线；面法向可选。

**验收数字（p171）**
- 矩形拉伸面：面积 = 周长×高（误差 `< 1e-6`）；
- 圆柱侧面（旋转 360°）：面积 `2πrh` 误差 `< 1e-6`；
- 放样 2 个同心圆：面积介于两圆面积之间，`valid=true`；
- 缝合成壳后 `valid=true`，面积与缝合前之和误差 `< 1e-6`；
- 修剪后面积 + 被剪面积 = 原面积（误差 `< 1e-6`）；
- 等参线数量与参数域一致（u/v 各 N 条）。

**不做**：G2 连续、曲面匹配、U/V 方向重建（可后置）、自由曲面控制点编辑（M7 再评估）。

### M4 / P172 B-rep 编辑

**目标**：任意 shape 的布尔与常用 B-rep 修形；为“建筑构件实体化”做准备。

**交付物**
- 布尔：任意 `TopoDS_Shape`（不限于 4 体素）的并/差/交；多重曲面与实体混合；
- 修形：圆角/倒角（等半径；变半径后置）、抽壳、偏移、加厚、按曲面/平面修剪实体、截面；
- 修复：`ShapeFix` / `Sewing` / 有效性检查；失败给可读原因；
- 提取：炸开面/边、提取边为曲线、提取面为曲面；
- 稳定拓扑命名：边/面稳定 id（M1 设计的标签 + 几何回退），编辑后引用不漂移。

**验收数字（p172）**
- 两个 1 m³ 立方体布尔差：体积 `1.000000 m³` 误差 `< 1e-6`；
- 圆角 R50 后体积减少量 = 解析值误差 `< 1%`；网格法向连续（抽样 100 点夹角 `< 5°`）；
- 抽壳壁厚 200 mm：体积 = 外体积−内体积，误差 `< 1%`；
- 截面面积与解析值误差 `< 1e-6`；
- `valid=true` 且 `ShapeFix` 后无 error；失败场景（自交/退化）给 `geo-kernel-failed` 原文；
- 提取面/边数量与 tessellate 的 face/edge 数一致。

**不做**：变半径圆角、曲面匹配、特征树全量重算、装配约束。

### M5 / P173 网格子系统

**目标**：网格成为一等多边形对象；与 Rhino 的“网格”基础对齐。

**交付物**
- `bio-mesh` 契约包：三角/四边混合网格、顶点/边/面、法线/UV、有效性；
- B-rep→网格（复用 `BRepMesh`，带 chord/angle/LOD）、网格→STL/OBJ/PLY/glTF；
- 网格布尔（独立核，首选 `manifold-3d` wasm；许可与体积先评审）；
- 修复（重复顶点/非流形边/孔洞）、减面（`meshoptimizer`）、平滑/重网格（基础版）；
- 网格显示（three.js）+ 网格选择/属性；
- 导入 OBJ/STL/PLY；STL 已导出，补导入。

**验收数字（p173）**
- 立方体 B-rep→网格：三角形数在预设区间、体积误差 `< 0.1%`；
- 两网格布尔并/差：体积误差 `< 0.1%`（相对解析值）；
- OBJ/STL/PLY 往返：bbox 误差 `< 1e-6`，三角形数一致；
- 减面至 50%：体积误差 `< 1%`，无孔洞（边界边数 0 或明确列出）；
- 修复后 `nonManifoldEdges = 0`。

**不做**：SubD、QuadRemesh、网格渲染材质、网格→NURBS 的高质量重建（Rhino 也有限）。

### M6 / P174 交换（3dm / DWG 3D / glTF）

**目标**：Rhino 用户能“带模型进来、改完带回去”。

**交付物**
- 3dm 读/写：openNURBS 编 wasm 或原生 sidecar（先做 spike 评估体积/许可/性能）；
  映射点/曲线/曲面/B-rep/网格、图层、组、块/实例、单位、材质（材质基础版）；
- DWG/DXF 3D 导入（若 draft-rs 不支持 3D，先做 DXF 3DFACE/网格）；
- glTF 导出（浏览器预览/交付）与基础导入；
- 往返保真报告：哪些对象/属性会丢，明确列出（不承诺“无损”）。

**验收数字（p174）**
- 3dm 往返：对象数保留率 ≥ 95%，图层名/颜色保留，bbox 误差 `< 1e-6`；
- 单位：mm 与 m 文件互转后尺寸正确（1:1000 不错位）；
- 块/实例：实例数保留，位置误差 `< 1e-6`；
- DWG 3D 导入：3DFACE 面数正确，网格可见；
- glTF 导出可被 three.js 加载，bbox 误差 `< 1e-6`。

**不做**：Rhino 的材质/渲染节点完整映射、Worksession、V-Ray 等插件数据。

### M7 / P175 Rhino 式交互

**目标**：把“能建模”变成“顺手建模”。

**交付物**
- Gumball（移动/旋转/缩放，轴/面/中心）、Osnap（端点/中点/交点/垂足/切点/最近点/网格/象限）、
  CPlane（工作平面）、命令行/别名（`L`/`C`/`REC`…）、坐标输入（`@dx,dy`、极坐标）；
- 选择过滤（点/线/面/体/网格）、框选、选择循环；
- 显示模式：线框/着色/半透明/消隐、等参线开关、剖切/裁剪平面；
- 分析：曲率梳、斑马线、拔模角、厚度/连续性（基础）、截面；
- 图层/组/块 UI（M6 数据模型就绪后）。

**验收数字（p175）**
- 8 类捕捉各 10 次命中率 100%；Gumball 拖动 1 m 后坐标误差 `< 1e-9`；
- 命令行 `L` 创建直线、`C` 圆、`REC` 矩形，与按钮命令产出一致；
- CPlane 切到 YZ 后，点输入 (1,0,0) 落到世界坐标 (0,1,0)；
- 斑马/曲率图随曲面更新；剖切平面移动后可见三角形变化；
- 图层隐藏后对象不可见、不可拾取，撤销恢复。

**不做**：完整渲染/材质、打印布局、Worksession、Rhino 脚本语言兼容。

### M8 / P176 几何 AI 工具 + 脚本

**目标**：把几何对象接进 AI 工具面与自动化。

**交付物**
- AI 工具：`geo.list/get/create/update/delete/measure` + 现有 `cad3d` 实体工具；
- 影响面：读直接执行、改可撤销、删/导出/保存不可逆需确认；
- 上下文：当前选择、对象数、单位、文档摘要；
- 脚本/API：本地 REST + 简单批处理（不引入 RhinoScript 兼容）；
- 与 P168 合并：P168 的实体工具作为 M8 的子集先行。

**验收数字（p176）**
- 工具表 8–12 个，schema 合法；
- 模型可创建直线/矩形面/拉伸面并写入文档（真机）；
- 删除需二次确认，拒绝时零写入；
- 脚本用例：清空→建 10 个点→建 9 条线→保存→重开，id 稳定。

---

## 5. 波次与并行（文件所有权）

原则：**契约先冻结，再并行实现**；每个波次结束必须审计 pass → CTO 全仓验证 → 合并 → 清理 worktree。

| 波次 | 并行任务 | 文件所有权 |
|---|---|---|
| 波 1 | M1 全部 | `bio-geo`、`bio-geo-model`、`bio-solid` 契约、worker、cad3d、`/api/geo/*`、p169 验收 |
| 波 2 | M2 曲线、M5a 网格对象/IO、M6a 3dm 读取 spike、M7a 选择/CPlane | 曲线 worker 与网格包、3dm loader、cad3d 选择模块互不重叠 |
| 波 3 | M3 曲面、M4a 布尔/截面、M5b 网格布尔/修复、M6b 3dm 写入 | worker 曲线/曲面/B-rep 分文件；网格/交换各自包 |
| 波 4 | M4b 圆角/抽壳/偏移、M7b Gumball/命令行/分析、M8 AI/脚本 | 客户端命令分文件；AI 工具表单独模块 |
| 波 5 | 集成硬化：性能、限额、错误码、文档、全量验收 | 全仓 |

**冲突预案**：M1 冻结 `bio-geo` 类型与 `/api/geo/*` 形状后，M2–M4 只新增 worker 文件与命令文件；
共享的 `index.ts` / 注册表由 CTO 合并；禁止跨里程碑改同一文件。

---

## 6. 需要拍板的决策

| # | 决策 | 选项 | 建议 |
|---|---|---|---|
| D1 | 目标级别 | L1 / L2 / L3 / L4 | **L2 + 3dm 导入**（M1–M4 + M6）；L3 按需追加 |
| D2 | 3dm 路线 | openNURBS wasm / 原生 sidecar / 只 STEP | 先 STEP；M6 做 spike 后定 wasm 或 sidecar；许可先评审 |
| D3 | 网格核 | manifold-3d + meshoptimizer / CGAL / Open3D / 自研 | **manifold-3d + meshoptimizer + 自研修复**，先评审许可与 wasm 体积 |
| D4 | 文档格式 | 纯 JSON / JSON + 嵌入 STEP/BREP / 二进制 | **JSON 定义 + 需要时嵌入 STEP**；body 按定义重建，session id 不入档 |
| D5 | 稳定拓扑命名 | 拓扑哈希 / 创建历史标签 + 几何回退 / 不做 | M1 出 ADR；**标签 + 几何回退**；不承诺 Rhino 级稳定 |
| D6 | Rhino history | 完整特征树 / 仅生成式曲面参数 / 不做 | **仅生成式曲面参数重算**；不追完整 history |

---

## 7. 风险

| 风险 | 影响 | 缓解 |
|---|---|---|
| OCCT wasm 内存/单线程 | 大模型 OOM、卡顿 | 沿用 10k/1.5 GB 限额；M6 评估原生 sidecar；网格化缓存 |
| 3dm/openNURBS 体积与许可 | 浏览器包体、合规 | 先 spike；许可评审；必要时 sidecar |
| 网格布尔鲁棒性 | 自交/非流形失败 | 容差策略 + 修复工具 + 失败原文；不静默 |
| 稳定拓扑命名 | 编辑后引用漂移 | M1 ADR + 几何回退 + 引用保护；明确“不保证 Rhino 级” |
| 范围蔓延 | 永远做不完 | 每个里程碑的“不做”清单 + 完成判据；L4 不启动 |
| 交互体验（Gumball/捕捉/命令行） | “能用但不顺手” | M7 单独验收；参考 CAD2D 已有捕捉/夹点实现 |
| AI 工具误删 | 数据丢失 | impact=irreversible + confirmed + 撤销兜底 |

---

## 8. 与现有代码/文档的关系

- 新增包：`packages/bio-geo`（契约/纯函数）、`packages/bio-geo-model`（文档/store）、
  `packages/bio-mesh`（M5）；`bio-plugin-cad3d` 继续做 UI + 内核桥，不把文档逻辑塞进插件。
- 复用：结构侧的文档/事务/撤销（`bio-struct-model` 的 store 与快照思路）、
  CAD2D 的捕捉/夹点/框选实现、cad3d 的视口/会话/命令表。
- 文档：每个里程碑新增 `docs/pXXX-*.md` + `docs/ui-mockups/real/pXXX-acceptance.mjs`；
  [p8.1](archive/deliveries/p8.1-arch-scheme-profile.md) 的“后续”改为指向本路线图；
  [ARCHITECTURE.md §8](ARCHITECTURE.md) 增加一行“三维几何对象层（规划中）”链接。
- P168 先行：现有实体的 AI 工具面可独立做，不依赖 M1，也不改变本路线图顺序。

---

## 9. 第一个里程碑 M1 的拆解（P169）

| 任务 | 内容 | 依赖 | 产出 |
|---|---|---|---|
| T1.1 | `bio-geo` 类型 + 校验 + 单位/容差 + 引用图 | — | 契约包 + 单测 |
| T1.2 | `ArchDocument v0.1` + 版本迁移 + 保存/打开 | T1.1 | `bio-geo-model` |
| T1.3 | `GeoStore`：CRUD + 事务 + undo/redo | T1.1、T1.2 | 单测（白盒） |
| T1.4 | `bio-solid` 契约扩展：`ShapeKind` + GeoKernel 方法 | T1.1 | 类型 + 单测 |
| T1.5 | worker：`makeVertex/makeEdge/makePolygon/makeWire/makeFace`、面/边 tessellate、ray | T1.4 | 集成测试 |
| T1.6 | `/api/geo/*` + 错误码 + 原子事务 | T1.3、T1.5 | HTTP 测试 |
| T1.7 | cad3d：点/线/多段线/矩形面命令 + 对象列表 + 属性面板 | T1.6 | 客户端测试 |
| T1.8 | 拾取/高亮：对象/面（ray）、选择集、框选 | T1.7 | 客户端测试 |
| T1.9 | 显示：点/线/面（网格+边界） | T1.7 | 视觉 + 像素断言 |
| T1.10 | p169 真机验收 + docs + 回归 | 全部 | 验收脚本 + 日志 |

**并行提议**：T1.1/T1.2 与 T1.4/T1.5 可并行（不同包）；T1.3 依赖 T1.2；
T1.7–T1.9 依赖 T1.6，但 UI 骨架可提前用 mock 契约开发。

---

## 10. 估时（粗估，含测试/验收/文档）

| 里程碑 | 人日 | 说明 |
|---|---|---|
| M1 | 20–30 | 底座，必须一次做扎实 |
| M2 | 20–30 | 曲线族 + 编辑 + 求交 |
| M3 | 30–45 | 曲面生成 + 修剪/缝合 |
| M4 | 30–50 | 任意 shape 布尔 + 修形 + 稳定命名 |
| M5 | 30–50 | 网格对象 + 布尔 + 修复/减面 |
| M6 | 25–40 | 3dm 是大头，取决于 wasm/sidecar 路线 |
| M7 | 25–40 | 交互细节多，易低估 |
| M8 | 10–20 | 在已有契约上接工具 |
| **合计** | **190–305 人日** | 不含 L4；实际受评审/验收节奏影响 |

说明：这是“一个人从头写”的粗估；用子代理并行可以把日历时间压到约 **4–6 个月**，
但**验收与返工**是瓶颈，不能按“子代理数量”线性压缩。

---

## 11. 明确不做（防蔓延）

- Rhino L4：SubD、QuadRemesh、渲染/材质/灯光、Worksession、完整插件生态；
- 完整特征历史/参数化重算、草图与装配约束求解；
- RhinoScript/Python 兼容层；
- IFC 交换（P3 另立）、结构分析模型并入建筑文档；
- 承诺“3dm 无损往返”：只承诺列出保真项与丢失项。
