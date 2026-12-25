# P169 三维几何对象层：基础底座（M1）

> 状态：**M1a 已完成（p169 61/61）；M1b 内核已完成（p170 58/58，见 p170-curves.md），曲线族 UI 已落地**
> 依据：[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) 的 M1 / P169。
> 本文件是 M1 的**实现契约**：包边界、文档模型、HTTP、UI、验收数字。
> 实现细节在代码与验收脚本里，这里不重复。

## 0. 范围：M1a / M1b

M1 拆成两批，**M1b 不阻塞 M1a 的可用性**：

| 批次 | 内容 | 状态 |
|---|---|---|
| **M1a** | 文档/对象模型、事务撤销、HTTP `/api/geo/*`、点/直线/多段线/矩形面、客户端显示与拾取、保存/打开 | ✅ 完成（p169 61/61） |
| **M1b** | OCCT 内核接线：vertex/edge/polygon/wire/face、面网格化、射线拾取、稳定边/面 id；曲面显示切到内核 | ✅ 内核已完成（p170）；显示切内核留 M3 |

M1a 的矩形面是**平面平行四边形**（origin + u + v），客户端精确三角化（2 个三角形），
拾取用 three.js Raycaster；M1b 再接 OCCT 的 `MakeFace`/`BRepMesh`/`BRep_Tool`，
平面结果与客户端一致，不改变文档格式。

## 1. 包与文件归属

```
packages/bio-geo/           契约 + 纯函数（零依赖）
packages/bio-geo-model/     文档/store/事务/撤销（只依赖 bio-geo）
examples/bio-demo-web/
  src/geo-api.ts            /api/geo/* 的请求处理（纯函数 + store + 保存/打开原子写）
  server.ts                 路由接线（只在 capabilities.cad3d 时可用）
packages/bio-plugin-cad3d/client/
  geo-model.js              文档 → 绘制数据（纯函数，可测）
  geo-viewport.js           点/线/面覆盖层 + 拾取（依赖 three）
  geo-dialogs.js            点/面等对话框（api.openDialog）
  geo-panel.js              右侧对象列表 + 属性
  geo-commands.js           功能区命令
  index.js                  接线（命令、面板、状态项）
docs/ui-mockups/real/p169-acceptance.mjs
```

**不放进插件**：文档/校验/撤销/HTTP/持久化。插件只做 UI 与交互。

### 1.1 M1a 交付与验证（2026-11-28）

- `bio-geo` + `bio-geo-model`：24 tests / 163 断言；`bio-geo` 零依赖，`bio-geo-model` 只依赖 `bio-geo`。
- `/api/geo/*`：13 tests / 178 断言；curl 冒烟覆盖创建/删除 409/undo/save/new/open/门禁。
- cad3d 客户端：60 tests（新增 36）；几何命令 10 条 + 面板 + 覆盖层 + 拾取；`window.__cad3dGeo` 调试钩子。
- 真机 `p169-acceptance.mjs`：**61/61 PASS**；点/线/多段线/面数字、拾取、撤销/重做、删除保护、保存/新建/打开、控制台 0 非预期 error。
- 几何命令提示走**视口底部窄条**（`.bio-cad3d-geo-hint`），不再每次拾取弹 toast（真人视觉复核发现会遮挡右栏）。
- M1a 明确未做：UI 上的“移动/旋转/缩放”命令（更新走 `POST /api/geo/update`，M1b 补拖拽/移动命令）；
  闭合多段线至少 3 点的校验（当前允许 2 点闭合，M1b 收紧）；未接 OCCT 面/边内核。

### 1.2 M1b 前置：OCCT 接线已实测（2026-11-28 spike）

本机 `opencascade.js@1.1.1`（wasm 65.9 MB，加载 ~1.8 s）实测可用：

| 能力 | 正确写法 / 数字 |
|---|---|
| 顶点 | `new BRepBuilderAPI_MakeVertex(gp_Pnt)`；`Vertex()`；bbox 精确 |
| 边 | `BRepBuilderAPI_MakeEdge_3(p1,p2)`；长度 5.0；`BRepGProp.LinearProperties(shape,props,false,false)` |
| 线框 | `BRepBuilderAPI_MakePolygon_1()` + `Add_1` + `Close()` + `Wire()`；开放 3 点=2 边、闭合 4 点=4 边 |
| 平面面 | `BRepBuilderAPI_MakeFace_15(wire,false)`；`SurfaceProperties_1(face,props,false,false)` 面积 8.0 |
| 网格化 | `BRepMesh_IncrementalMesh_2(shape, deflection, false, angle, false)`（必须 5 参）；4×2 面→4 节点/2 三角形 |
| 三角剖分 | `BRep_Tool.Triangulation(face, TopLoc_Location_1())`（只认 TopoDS_Face）；索引 1-based |
| 射线 | `gp_Lin_3(pnt, gp_Dir_4)` + `IntCurvesFace_ShapeIntersector`；命中 (2,1,0)，W=5 |

接线前要修：`solid-loader.ts` 把 `TopExp_Explorer_2` 当 2 参用，实际是 3 参 `(shape, toFind, toAvoid)`。
M1b 的范围与顺序见 roadmap M1 与本节；不改文档格式。

## 2. 文档模型（`bio-geo`）

见 `packages/bio-geo/src/types.ts`：

- `ArchDocument { format:'bio-arch', version:1, units:'m', tolerance, objects, counters }`；
- 对象：`point`（坐标）、`line`（两个点引用）、`polyline`（点引用数组 + closed）、
  `planar-surface`（origin/u/v 三个点引用，平行四边形）；
- id：`pt-N` / `cv-N` / `sf-N`，全文档唯一，计数器持久化，删除不回收；
- 引用只允许 point；line 端点不同且不重合（≤ tolerance 视为退化）；
- polyline ≥ 2 点、点不重复、closed 不重复首点；planar-surface 的 u/v 不与 origin
  重合且叉积长度 > tolerance；
- 单位固定 m；tolerance 默认 `1e-6 m`。

**校验**：`validateArchDocument` 绝不抛异常，逐条报 error/warning。
**查询**：`resolvePoint`/`lineEndpoints`/`polylineVertices`/`surfaceCorners`/
`surfaceNormal`/`polylineLength`/`surfaceArea`/`referrersOf`/`documentStats`。
**序列化**：`parseArchDocument`（校验 + 深拷贝）、`serializeArchDocument`。

## 3. 存储与撤销（`bio-geo-model`）

`GeoStore`：

- 一次公开写操作 = 一条 undo；undo/redo 恢复完整文档（含 id/计数器/引用）；
- 写前构造新文档、整体校验，error 时零写入、抛 `GeoStoreError`；
- `deleteObject(id, {force})`：被引用且未 force → `geo-in-use` + referrers；
  force 级联删除（一条 undo）；
- 历史深度 100；undo 后再写清空 redo；`load()` 校验后替换并清历史；
- `document` 返回深拷贝，外部不能改内部；
- 更新点后，引用它的 line/polyline/surface 自动跟随（按 id 引用）。

## 4. HTTP `/api/geo/*`

只在 `capabilities.cad3d === true` 时可用，否则 503 `geo-disabled`。
统一响应 `{ok:true,...}` / `{ok:false,error:{code,message,field?}}`。

| 方法/路径 | 请求 | 响应 |
|---|---|---|
| `GET /api/geo/state` | — | `{ok, document, history}` |
| `POST /api/geo/objects` | `{kind:'point', point, style?}` 或 `{kind:'line', start, end}` 或 `{kind:'polyline', points, closed?}` 或 `{kind:'planar-surface', origin, u, v}` | `{ok, document, history, id}` |
| `POST /api/geo/update` | `{id, patch}` | `{ok, document, history}` |
| `POST /api/geo/delete` | `{id, force?}` | `{ok, document, history, deleted}` |
| `POST /api/geo/undo` / `redo` | — | `{ok, document, history}` |
| `POST /api/geo/save` | — | `{ok, path, savedAt}`（原子写 `DATA_DIR/arch-geo.json`） |
| `POST /api/geo/open` | — | `{ok, document, history}`（读文件、校验、清历史） |
| `POST /api/geo/new` | — | `{ok, document, history}`（空文档、清历史） |

错误码：`geo-disabled`(503)、`geo-invalid-parameter`(400)、`geo-not-found`(404)、
`geo-in-use`(409，带 referrers)、`geo-invalid-document`(422)、
`geo-save-failed`/`geo-open-failed`(422)、`geo-unavailable`(503)。
删除被引用对象时 HTTP 409 的 body 必须带 `error.referrers`（id/kind/name）。

## 5. 客户端（cad3d）

### 命令（建模页）
| id | 标题 | 行为 |
|---|---|---|
| `cad3d.geo.point` | 点… | 对话框输入 X/Y/Z（m）→ 创建点 |
| `cad3d.geo.line` | 直线 | 依次点选两个点（拾取）→ 创建直线 |
| `cad3d.geo.polyline` | 多段线 | 连续点选点，Enter/双击结束，Esc 取消 |
| `cad3d.geo.surface` | 矩形面 | 依次点选 origin/u/v 三个点 → 创建平行四边形面 |
| `cad3d.geo.delete` | 删除 | 删除当前选择；409 显示引用者，不自动级联 |
| `cad3d.geo.undo` / `redo` | 撤销 / 重做 | 调 HTTP，刷新 |
| `cad3d.geo.save` / `open` / `new` | 保存 / 打开 / 新建 | 调 HTTP |

命令在 `capabilities.cad3d`、`/api/geo/state` 可读时启用；失败原文 notify。

### 面板
- 右侧面板 `bio-plugin-cad3d.geo-objects`（slot: right）：对象列表（点/曲线/面分组）
  + 选中对象属性（id/类型/坐标或长度/面积/名称/可见）。
- 视口覆盖层：
  - 点：`THREE.Points`（小方块/圆点，选中高亮）；
  - 线/折线：`THREE.Line`（选中加粗/变色）；
  - 面：双三角形 BufferGeometry（DoubleSide，半透明；选中高亮）；
  - 拾取优先级：点 > 线 > 面；阈值按屏幕像素换算；点击空白清空选择。
- 选择状态与右侧列表双向同步。
- 命令提示（拾取起点/进度/取消）显示在视口底部窄条 `.bio-cad3d-geo-hint`，
  不再走 toast；成功/错误仍走 `api.notify`，避免提示堆叠遮挡右栏。

### 对话框
用 `api.openDialog`（宿主 facade）+ DOM；不新增原生 alert/confirm/prompt。
点对话框：X/Y/Z（米，允许小数，非法内联报错，零写入）。
面拾取时若点不足 3 个，状态提示还差几个，不弹假成功。

## 6. 验收 p169（真机）

`node docs/ui-mockups/real/p169-acceptance.mjs`（端口 5229，隔离 `/tmp/p169-*`，
`BIO_PROFILE=arch-scheme`，自起服务）。至少覆盖：

1. `/api/profile` 为 arch-scheme、`cad3d:true`；`/api/geo/state` 空文档；UI 有几何命令/面板。
2. 点：对话框创建 `(0,0,0)`、`(3,4,0)`；state 两个 `pt-*`；画布出现点（像素/对象计数）。
3. 直线：拾取两点创建；`/api/geo/state` 中 line 端点正确，长度 5.000000。
4. 多段线：三个点创建；长度 = 3+4+5=12（按坐标设计）；closed=false。
5. 矩形面：origin/u/v 三点创建；面积 8.000000；法向 ±Z；画布出现面。
6. 拾取：点/线/面各点中一次，右侧属性显示对应 id；点击空白清空。
7. 更新：移动 `(3,4,0)` 到 `(3,0,0)` 后线长 3.000000；撤销一次回 5.000000；重做回 3.000000。
8. 删除保护：删除被引用的点 → 409/提示引用者；先删线再删点成功。
9. 保存/打开：保存后新建空文档，再打开，对象/id/引用/计数器恢复；再次打开 id 仍稳定。
10. 控制台 0 非预期 error；`/api/struct/*` 仍 503。

日志 `p169-verify-log.txt`；截图 `p169-01..05.png`（本地点/线/面、属性、删除保护）。

## 7. 非目标（M1）

- OCCT 面/边 kernel（M1b）、曲线族（M2）、曲面生成（M3）、B-rep 编辑（M4）；
- 网格对象（M5）、3dm（M6）、Gumball/Osnap/CPlane/命令行（M7）、AI 工具（M8）；
- 锁定/多人协作、图层/块、i18n 全量、撤销服务端跨会话持久化。

## 8. 完成判据

- `pnpm run build` / `typecheck` / `check:styles` 0；全量 `pnpm test` 绿；
- p169 真机 0 FAIL，且断言数字来自真实 HTTP/画布；
- 保存/打开在新进程（验收内的 open）能恢复；
- 文档/ADR 指向实际代码；不 push。
