# 三维 CAD 几何：文档对象、曲线、曲面、多重曲面、块与 3dm/DXF 交换

> 先 `cad.get_state` 读当前文档，再按“点/曲线 → 标注 → 曲面 → 多重曲面/块”推进；创建/编辑都记**一条 undo**，失败零写入；native-only 能力未握手时原文拒绝，不伪造。

## 1. 文档与对象模型

- 几何文档（`bio-arch` v2）里的对象都有 `id`、`kind`、`layerId`，id 由服务端计数器分配（`pt-*` / `cv-*` / `sf-*` / `ms-*`），**删除不复用**。
- `cad.get_state` 给版本、单位（米）、各类型计数、图层、当前选中 id 与撤销历史；`cad.list_objects` 按 `kind` 列 id。**不要猜 id**：任何按 id 的写工具都先读这两条之一。
- `cad.get_selection` 读用户眼前的选择集；`cad.select_objects` 只改选择、不写文档。
- 对象引用的是**点**（曲线的控制点/拟合点、曲面的边界点）。点被曲线引用后不能单独删除；删除曲线时服务端会一并处理。

## 2. 基础图元与曲线

| 目标 | 工具 | 说明 |
|---|---|---|
| 建点 | `cad.create_point` | 坐标（米）；可被曲线引用 |
| 建直线 | `cad.create_line` | 两端可给坐标或已有点 id；坐标路径会在同一批里建端点 |
| 建圆 | `cad.create_circle` | 圆心 + 半径 + 法向（缺省 +Z） |
| 建样条 | `cad.create_spline` | 拟合点坐标；不额外建控制点 |
| 建弧 | `cad.create_arc` | 起点/弧上一点/终点（坐标或点 id，不能混用） |
| 建椭圆 | `cad.create_ellipse` | 中心 + 长短轴 + 旋转（**度**） |
| 挤出曲面 | `cad.create_extrude_surface` | 轮廓（闭合曲线或点环）+ 挤出向量 |

曲线编辑：

- `cad.offset_curve`：圆 → 一条偏移曲线；距离为 0 或样条等不支持的类型先拒绝。
- `cad.trim_curve`：按归一化区间 `[start, end]`（0–1）建 trimmed-curve。
- `cad.split_curve`：给分割参数，乱序会自动升序，产出多段；同一批一条 undo。
- `cad.join_curves`：多段线拼接；先建新线再删源线，同一脚本事务。
- `cad.project_point`：把已有点投影到曲线，新建点；与已有点重合时不新增。
- `cad.intersect_curves`：求交点并按 1e-6 去重后批量建点；无交点不写文档。
- `cad.self_intersect_curve`：只读检测一条曲线与自身的交点，返回坐标/两处参数/`transverse` 与后端 `warnings`（相切、重合说明）；不写文档、不建点。

所有“坐标 / 点 id 二选一”的参数在参数表里按数组声明；工具内部校验字符串 id，混用会被拒绝。

### 2.1 标注（线性尺寸 / 文字 / 引线 / 标高）

`cad.create_annotation` 一条工具按 `kind` 分派四族（文档层 `an-N`，四族共用 `counters.annotation`）：

| kind | 必填 | 可选 | 说明 |
|---|---|---|---|
| `linear-dimension` | `start` / `end` | `offset` | 两端可给**坐标或已有点 id**（可混用）；`offset` 是尺寸线的米制位移，缺省 `[0, 0, 0.5]`（与标注对话框同值）。两端引用同一个点会被写闸门拒绝。 |
| `text` | `position` + `text` | `rotation`（**度**）/ `height` | `rotation` 文档存弧度，工具内由度换算；`height` 米、缺省 0.25（与文字对话框同值）。 |
| `leader` | `points`（≥2）+ `text` | `height` | `points` 每项可给坐标或点 id；同一引线内不能重复引用同一个点。 |
| `level` | `position` | `text` | 锚点 Z 自动作为标高值；`text` 写入 `textOverride`（例如 `±0.000`），留空 = 自动显示 `Z=… m`。 |

- 坐标端点会在**同一批**里先建点（按 `counters` 试算 `pt-N`），注释再引用这些 id；整批只产生**一条 undo**。只给点 id 时不会重复建点。
- 失败带稳定错误码：`annotation-kind-unknown`（未知/缺 `kind`）、`annotation-text-missing`（文字/引线缺 `text`）、
  `annotation-text-too-long`、`annotation-endpoints-missing`（尺寸缺 `start`/`end`）、`annotation-points-missing`、
  `annotation-points-duplicate`、`annotation-position-missing`、`annotation-point-invalid`、`annotation-offset-invalid`、
  `annotation-height-invalid`。空串/非字符串等形状错误由参数校验先拦（零请求）。
- 读回：`cad.list_objects` 对注释对象带 `kind` + 关键字段（`start`/`end`/`points`/`position`/`point`/`offset`/`text`/`textOverride`/`height`/`rotation`/`precision`），
  `cad.get_state.byKind` 给计数。三维没有 `query_entities`，`list_objects` 就是等价读法。
- 改文字：`cad.update_objects` 的 `patch.text`（整体替换，只适用于 `text` / `leader`；标高用 `textOverride`）。删除走 `cad.delete_objects`。

## 3. 变换与复制

- `cad.move_objects`：按 `delta` 平移；点引用一起移动。
- `cad.rotate_objects`：绕任意轴旋转，`angle` 用**度**；缺省中心是选中对象包围盒中心。
- `cad.scale_objects`：等比缩放，可显式给中心。
- `cad.copy_objects`：复制并偏移；点与副本在同一条批量里创建，id 对不上会整体撤销。

变换只动几何，不改图层/名称。复制不是“移动原件”。

## 4. 图层与选择

- `cad.list_layers` 读图层行（对象数/当前层标记）。
- `cad.create_layer` / `cad.update_layer`（补丁：name/color/visible/locked）/ `cad.set_current_layer` / `cad.assign_layer` / `cad.delete_layer`。
- 写对象时 `layerId` 缺省 = 当前图层；服务端只允许写入当前图层，非当前层会给可操作错误。
- 删除图层是可 undo 的写事务；当前层/最后层/仍在用的层会被拒绝，原因是原文。

## 4.1 对象属性与元数据（`cad.update_objects`）

- `cad.update_objects`：对一批对象应用**同一份补丁**，一次调用 = **一条 undo**（所有 id 在同一次历史提交里写入，不是每对象一步）。补丁语义：缺字段 = 保持原值。
- 可改字段（三维）：
  - `name` → 对象显示名（写入 `GeoStyle.name`，不是块定义名）。
  - `style.color` 必须 `#rrggbb`（6 位十六进制，大小写不敏感）；`style.visible` / `style.locked` 只能**进一步**关闭/锁定，图层仍优先（ByLayer）。
  - `userStrings`：扁平字符串表，**整体替换**；`{}` = 清空；键 1..256 字符且不含控制字符、值 ≤ 8192、≤ 256 条。
  - `userData`：`{pluginId, classId?, className?, dataBase64?, archiveVersion?}` 数组，**整体替换**；`[]` = 清空；≤ 64 条，`dataBase64` 必须合法（长度是 4 的倍数、≤ 8 MB）。`dataBase64` 是插件私有字节，**不要**试图解释内容。
  - `text`：标注文字**整体替换**（1..512 字符，首尾空格裁掉）；只适用于 `text` / `leader` 两种注释（`level` 的覆盖文字是 `textOverride`，不在本补丁里）。它是 `cad.create_annotation` 的“改”入口：建 → 改 → 删都走文档 store，一条 undo。
- 删除单个 userStrings 键：没有“按键删除”参数，必须把**完整目标表**传回来（整体替换）。先读全量再删键，别漏掉其它键。
- 校验失败**零写入**，错误码对模型可操作：`cad-invalid-ids`（空/类型错）、`cad-duplicate-ids`、`cad-object-not-found`、`patch-field-unsupported`（未知 patch 字段）、`style-field-unsupported`、`cad-invalid-color`、`cad-invalid-user-strings`、`cad-invalid-user-data`、`cad-invalid-text`（空/超长）、`patch-text-unsupported`（目标不是 text/leader）、`cad-empty-patch`；服务端写闸门另有 `geo-user-strings-invalid` / `geo-user-data-invalid`（上限/编码）。

**便捷包装（对象显隐）**

- `cad.hide_objects` / `cad.isolate_objects` / `cad.show_all`：在 `cad.update_objects` 之上包装 `style.visible`，**整批一次写入 = 一条 undo**；`ids` 省略时用当前选中（`show_all` 无参数，且没有隐藏对象时不写历史）。
- `cad.hide_objects` 写 `visible=false`；`cad.isolate_objects` 对目标写 `visible=true`、其余全部 `false`（可重复隔离）；`cad.show_all` 只把 `visible=false` 的对象恢复 `true`。
- 与二维**同名但语义不同**：三维写的是**持久化文档数据**（保存/读回仍在，`cad.undo` 可恢复）；二维是**视图状态**（不写盘、不进撤销栈），见 [cad-2d](cad-2d.md) 的对象级隐藏一节。

**读侧：列表只给提示，全量要显式请求**

- `cad.list_objects` / `cad.get_selection`：带元数据的对象只给 `hasUserData: true`；要完整 `userStrings` / `userData` 传 `includeUserData: true`（对象多时上下文会明显变大）。
- `cad.get_state`：给 `objectsWithUserData` 计数，用于判断“这份文档有没有值得读的元数据”。
- `cad.get_polysurface`：单对象详情，**默认**带全量 `userStrings` / `userData`（一条结果不会撑爆上下文）。

**能力矩阵（与二维对照）**

| patch 字段 | 三维（本工具） | 二维图纸 |
|---|---|---|
| `userStrings` / `userData` | 支持（写入文档、随存档持久化） | **不支持**：DXF 没有对象级用户字符串/用户数据通道 |
| `style.color` / `locked` | 支持（对象级覆盖，ByLayer） | **不支持**：二维颜色/锁定在**图层**上（见 [cad-2d](cad-2d.md) 的图层工具） |
| `style.visible` | 支持（对象级覆盖，**持久化**；`cad.hide_objects` / `cad.isolate_objects` / `cad.show_all` 是便捷包装，一批一条 undo） | **同名不同语义**：二维同名工具是**视图状态**（不写盘、不进 undo，`impact: read`）；DXF 没有持久化的对象显隐通道 |
| `name` | 支持 | **不支持**：二维图元没有对象名 |

二维 CAD 是并列 profile，**不注册**本工具；需要改二维图元请用 [cad-2d](cad-2d.md) 里的图层/文字工具。

## 4.2 文档级元数据（`cad.update_document`）

> 与 4.1 的对象级元数据不是一层：这里写的是**整份文档**的 3dm document user strings / user data，读侧在 `cad.get_state`。

- `cad.update_document`：`patch: {userStrings?, userData?}`，一次调用 = **一条 undo**（与对象写共用同一份历史，撤销标签「更新文档元数据」）。
- 语义与对象级一致：**键存在 = 整体替换**，`userStrings: {}` / `userData: []` = 清空；缺键保持原值。`userStrings` 键 1..256 字符、值 ≤ 8192、≤ 256 条；`userData` 每项 `pluginId` 必填（1..128 字符），`classId`/`className`/`dataBase64` 可选（`dataBase64` 必须合法 base64，长度是 4 的倍数），≤ 64 条。
- 校验失败**零写入**，客户端先给可读错误码（零请求）：`cad-invalid-patch`（patch 不是对象）、`patch-field-unsupported`（未知字段）、`cad-invalid-user-strings`、`cad-invalid-user-data`、`cad-empty-patch`；服务端写闸门另有 `geo-invalid-document` + issues（值上限/编码）。
- 读侧：`cad.get_state` 默认只给 `hasDocumentUserData` 布尔；传 `includeUserData: true` 才返回全量 `documentUserStrings` / `documentUserData`（与对象列表的“默认提示、显式全量”同口径）。
- 持久化边界（不要向用户含糊）：
  - **Bio 文档自身**（`/api/geo/save` 的 `arch-geo.json`）会原样保存两个字段，重开仍在。
  - **3dm**：`userStrings` 由导入/导出通道真实读写（`document.userStrings` ↔ 3dm document strings）；**`userData` 在 wasm 导出时明确 N/A**——rhino3dm wasm 没有 `ON_UserData` 写 API，导出会给 warning 并跳过，需要往返请走原生 `--write-doc`。不是静默丢，但也不是“随便导出 3dm 就带上”。
- 这一步没有开放 `units`：三维 `ArchDocument.units` 是字面量 `'m'`（模型只支持米），多单位是模型级工程，不在本轮；`tolerance` 只读且改它会让既有几何/派生结果失效，契约未定前不开放。

**能力矩阵（文档级）**

| 能力 | 三维（`arch-scheme`） | 二维图纸（`cad-only`） |
|---|---|---|
| 文档级 `userStrings` / `userData` | **支持**：`cad.update_document` 写、`cad.get_state` 读；Bio 文档持久化；3dm 只对 `userStrings` 真实往返（`userData` wasm 导出 N/A） | **不支持**：DXF 没有文档级用户字符串/用户数据通道 |
| 图纸单位 | **不支持改**：`units: 'm'` 是字面量，模型只支持米 | **支持**：DXF `$INSUNITS` 0..20，保存写回；工具见 [cad-2d](cad-2d.md) 的“图纸单位” |
| `tolerance` | **只读**：没有 setter，改它会让既有几何/派生结果失效，契约未定前不动 | — |

反过来二维也缺 4.1 的对象级元数据（DXF 无对象通道），这是**能力边界**，不是工具忘了注册。

## 5. 曲面

| 工具 | 做什么 |
|---|---|
| `cad.create_planar_surface` | 平面面：闭合边界（曲线 id 或点环） |
| `cad.create_revolve_surface` | 旋转面：轮廓 + 轴 + 角度（度） |
| `cad.create_loft_surface` | 放样：≥2 个等点数截面 |
| `cad.create_sweep_surface` | 扫掠：profile + path（path/rail 同义） |
| `cad.create_patch_surface` | 嵌面：闭合边界 |
| `cad.sew_surfaces` | 缝合多个曲面为 B-rep 结果 |
| `cad.trim_surface` | 按当前工作平面 + offset 修剪，保留侧 positive/negative |

曲面创建是一条 undo；缝合/修剪的结果只活在 B-rep 会话（`brep-*`），源曲面保留，可释放而无需撤销文档。

### 5.1 曲面历史编辑（写文档对象，一条 undo）

- `cad.join_surfaces`：≥2 个曲面 → `joined-surface`（`sources` 历史，删除保护仍生效）；写文档前先内核预览同一条重建链，失败零写入。与 `cad.sew_surfaces` 的区别是**持久化历史对象** vs 临时 `brep-*`。
- `cad.trim_surface_by_curve`：1 个曲面 + ≥1 条闭合共面边界曲线 → `trimmed-surface`；`keep` 为 `inside` / `outside`，保留 `source`/`cutters`。
- `cad.untrim_surface`：删除 `trimmed-surface` 的修剪历史，来源曲面从未被改、原样保留。
- `cad.offset_surface`：`offset-surface`（source + distance，非零；正沿法向）。
- `cad.shell_surface`：`shell-surface`（source + thickness > 0，面/壳加厚成实体）。
- `cad.network_surface`：2 条截面放样 / 3–4 条闭环 Coons 填充 → `polysurface`；只接受**开放**曲线，走 native sidecar。
- `cad.fillet_polysurface_edges`：多重曲面选中边 → 半径 → 写回同一个对象（保留样式/溯源），走 native sidecar。
- `cad.blend_polysurface_edges`：BlendEdge（原生边混接）——G1/G2 + 常量/两端不同/沿边变半径，写回同一个对象；G2 只承诺 fillet 曲面内部 C2。
- `cad.blend_polysurface_surfaces`：Surface Blend（原生面混接）——同一个自由边界环上的 2 条开放边界边 → G0/G1 过渡面（面/壳），G2 明确不支持；G1 实测法向角误差超阈值时如实失败。
- `cad.untrim_surface_face`：多重曲面选中**面** → 删掉该面的修剪边界、回到底层 B 样条曲面的自然参数域，其它面/逐面颜色不变，写回同一个对象（一条 undo）。只支持 B 样条面：平面/圆柱/球面等解析面的自然域无界，sidecar 明确拒绝（不伪造“已恢复”）；自然域超出相邻面时壳会开放，返回 `closed=false` 与自由边数。`cad.untrim_surface` 是**文档级**恢复（删除 `trimmed-surface` 历史），两者不是同一件事。

选择语义与命令层同一套：AI 按 id 点名时会临时拼成选择快照，跑同一份 `surfaceHistoryReason` / `surfaceEditReason` 判定，所以“按钮点不了”和“工具做不了”给同一句话。`network_surface` / `fillet_polysurface_edges` / `blend_polysurface_edges` / `blend_polysurface_surfaces` 在 wasm 或 native 能力未声明时直接返回能力项名与原文原因，**不发假请求、不伪造结果**。

### 5.2 文档级 NURBS 曲面（P293）

> 与 S5 的原生临时控制网（`/api/native/surface/*`，不写文档）不同：这两条工具写的是**可保存/重开/撤销**的 `nurbs-surface` 文档对象。

- `cad.create_nurbs_surface`：`poles` 是 `[x,y,z]` 的二维网格（`poles[u][v]`，至少 2×2），`degreeU`/`degreeV` 缺省 2（必须小于对应方向极点数）；节点不手填，按 clamped 均匀规则由极点数量/次数生成。`weights`（与 poles 同形、全正）可选；`closedU`/`closedV` 要求首尾极点行/列重合。只产生**一条 undo**。
- `cad.edit_surface_poles`：`objectId` + `moves`（每项 `{u, v, point}`，0 基下标、米）；整批写成一个完整极点网格，只产生**一条 undo**；越界/非有限坐标整批拒绝，不做静默 clamp。
- 显示/重建由 native sidecar 完成（wasm 曲面内核没有 B 样条构造入口）：只改极点坐标时客户端走 `setPole` 增量重建，不新建 sidecar 曲面。native 不可用时文档数据仍然可创建/保存，但视口不画面并显示可读原因；**插入/删除极点、权重编辑、任意节点向量与把一般曲面转 NURBS 明确未做**。

### 5.3 曲面匹配（P306 MatchSrf，原生）

- `cad.match_surface`：把 `sourceId` 这条**非有理 NURBS 控制网面**的边界按 `G0`（位置）/`G1`（切向）/`G2`（曲率）精确匹配到 `targetId` 的边界。`sourceSide`/`targetSide` 取四条自然等参边之一：`v0`/`v1`（沿 U 方向的边界）或 `u0`/`u1`。
- 只支持**可精确匹配**的范围：两侧沿边方向的次数与极点数目必须相同（G0）；`G1`/`G2` 还要求跨边界方向同规格，`G2` 需要跨边界至少 3 个极点。达不到就返回原文原因（例如「v1 沿 U 方向为 3 个极点 / 2 度…精确 G0 要求…」），**不做最小二乘近似**。
- 参数曲面（拉伸/旋转/放样/补面/多重曲面）没有可改的控制网，会明确拒绝；有理（加权）曲面同样拒绝（权值会改变极点与边界控制点的对应关系）。
- 成功只改源面**极点**（行列/次数不变），一条 undo；`keepTarget=false` 时在同一条 undo 里删除目标对象（受引用保护，被其它对象引用则整条事务零写入）。
- 结果回实测偏差：`maxPosition`（边界到目标曲面的最大投影距离，米）、`maxNormalAngleDeg`（法向夹角，度）、`maxCurvatureDelta`（主曲率差，1/m）。不要对用户承诺“完全贴合”，数字就是结论。
- native 能力 `surfaceMatch`（sidecar 握手 `matchSurface`）未声明时直接返回能力项名与原文原因，不发假请求、不伪造匹配。

## 6. 多重曲面（持久化 B-Rep）

- `cad.get_polysurface`：只读持久化摘要——面积、valid、solid、面数与逐面面积、边数与逐边相邻面号（0 基），以及 sources/editHistory/bounds。面号/边号是下面三条工具的输入；不回 B-Rep 字节。
- `cad.capture_polysurface`：≥1 个曲面（含 Join/修剪历史面）的精确 B-Rep、face/edge 拓扑与显示网格 → `polysurface` 文档对象；多张面先按 Join 同链缝成临时 `brep-N` 再整体捕获，临时结果随即释放。已经是 `polysurface` 的对象会被拒绝。
- `cad.extract_polysurface_faces`：选中面逐一提取成新 `polysurface`（来源保留、sources 记录来源），一条 `createBatch` 一条 undo。
- `cad.explode_polysurface`：按面炸开成多个对象，**同事务**删除原对象；结果用 `editHistory` 记录 explode 溯源。
- `cad.split_polysurface`：`faceIndices` 分“选中面 / 其余面”；`edgeIndices` 按剪开的边取连通分量；两种输入恰好给一种。给全部面等于没分割，会拒绝。
- `cad.rebuild_polysurface`：重新捕获并写回**同一个**对象（面级编辑后刷新）；面数变化会如实报告，不静默覆盖成看起来一样的对象。

## 7. 块

- `cad.list_blocks`：定义（id/名称/对象数/被实例引用数）与实例（definitionId/insert/rotation/scale），以及当前正在编辑哪个定义。
- `cad.create_block`：`replace=false`（缺省）只建定义、原对象留在模型空间；`replace=true` 在同一事务里建“定义 + 实例”并删除原对象。定义与实例 id 按 `counters.block` 预测并逐项对账，不一致会撤销并报错。
- `cad.insert_block`：`definitionId` 必须是已存在的 `block-definition`；`insert` 米制插入点，`rotation` 度，`scale` 三轴（分量 > 0）。
- `cad.explode_block`：把实例展开成普通几何并删除实例；非等比缩放/缺定义/成环由服务端 422 原文拒绝。
- 定义编辑：`cad.open_block_definition` → 在局部几何上编辑 → `cad.save_block_edit`（可选改名，写回是一条 undo）或 `cad.cancel_block_edit`（丢弃、不产生 undo）。编辑期间块库级写工具（创建/插入/炸开/打开另一个定义）按命令层同一句话拒绝；几何编辑工具不受影响。

## 8. 实体（B-rep）

- `cad.list_bodies` 列出实体会话里的 bodyId（体积/质量/面数/三角数）与当前选中实体。**bodyId 不是文档对象 id**。
- 六种编辑：`cad.fillet_body`（圆角）、`cad.chamfer_body`（倒角）、`cad.shell_body`（抽壳）、`cad.offset_body`（偏移）、`cad.thicken_body`（加厚）、`cad.section_bodies`（截面）。
- 每个工具一次只处理一个操作，结果登记为 `brep-*` 并做三角化以便视口显示；不替换源 body、不写文档。内核拒绝（如“thicken 需要面/壳体”）时把 message 原文返回。

## 9. 3dm / DXF 交换

### 9.1 3dm

- `cad.export_3dm`：把当前文档导出为 `model.3dm` 并触发浏览器下载；只回 `{filename, bytes, warnings}`，**base64 不进上下文**。只读文档、可重复执行。
- `cad.import_3dm`：解析 3dm 并**整份替换当前文档**。旧文档与撤销历史都会丢失，`impact: irreversible`，AI 面板会先要求用户确认；失败原因（例如文件头校验失败）原文返回。
- 交换字节上限：解码后 ≤ 8 MB。

### 9.2 DXF（曲线交换，P294）

- `cad.import_dxf`：上传 `.dxf`（base64，解码后 ≤ 8 MB），把 **LINE / LWPOLYLINE / POLYLINE / CIRCLE / ARC / SPLINE** 转成文档曲线并**追加**到当前文档；`impact: reversible`，一次导入 = **一条 undo**，旧对象保留。Z 保留，单位按 DXF `$INSUNITS` 换算成米（未声明时按米并在 `notes` 说明）。
- `cad.export_dxf`：把当前文档的曲线导出为 `model.dxf` 并触发下载；`impact: read`，只回 `{filename, bytes, skipped, notes}`，**base64 不进上下文**。
- DXF 只承载曲线：点 / 曲面 / 网格 / 注释 / 块不导出，逐条进 `skipped`；样条/椭圆/NURBS/修剪/偏移曲线在当前内核下按折线（polyline3d）近似，`notes` 会明确说明，不当成精确曲线。
- 导入侧 DXF 图层未映射成文档图层（全部落在当前图层，`notes` 列出原图层名）；INSERT 块引用不导入，`skipped`/`notes` 报告块名与数量；MTEXT/DIMENSION/HATCH 等不支持的实体逐条报告，不静默丢弃。
- 无 draft wasm 时服务端返回 **503**（不伪造 DXF）；解析失败/单位不支持/没有可导入曲线时**零写入**。

### 9.3 STEP（不提供 AI 工具，只说明边界）

STEP 导入/导出在界面上已实现，但**故意不注册** `cad.*` AI 工具：

- **导入需要用户选本地文件。** 现有入口是 `session.importStep`（`/api/solid/import`）背后的文件选择器，AI 手里没有本地路径、也不该猜路径；把路径当参数等于让模型请求“读我碰不到的文件”。真要让 AI 参与，正确做法是用户先导入、再由 AI 用 `cad.list_objects` / `cad.get_polysurface` 读结果，而不是造一个“猜路径”的工具。
- **导出是字节流下载。** `/api/solid/export` 直接把 STEP 字节交给浏览器下载；塞进工具返回值只能靠 base64，一份实体 STEP 的 base64 足以撑爆上下文（与 3dm/网格导出“只回 `{filename, bytes}`、base64 不进上下文”同口径）。而 `session.exportStep` 的结果本身也不是“一条 undo 的文档层写”，无法用 undo 对账。
- 因此 STEP 的能力边界写在这里、不落到工具表：**不要**寻找不存在的 STEP 导入/导出工具；需要交换时请用户在文件界面操作，之后再用只读工具核对结果。

## 10. 失败与确认口径

- `impact: read` 直接执行；`reversible`（改内存文档、一条 undo）自动执行；`irreversible`（替换文档/删除）必须确认。
- 失败统一返回 `{ ok:false, error }`；参数问题可能附 `issues`。**同一个坏调用不要连试三次**，按 `error` 修正参数或改走只读工具确认现状。
- 删除对象 `cad.delete_objects` 是 `irreversible`：删除后撤销也拿不回 id 之外的引用关系，先读引用再删。

## 相关工具（真实名）

cad.get_state、cad.list_objects、cad.create_point、cad.create_line、cad.create_circle、cad.create_spline、cad.create_annotation、cad.create_extrude_surface、cad.delete_objects、cad.run_script、cad.get_selection、cad.create_arc、cad.create_ellipse、cad.offset_curve、cad.trim_curve、cad.split_curve、cad.join_curves、cad.project_point、cad.intersect_curves、cad.self_intersect_curve、cad.move_objects、cad.rotate_objects、cad.scale_objects、cad.copy_objects、cad.update_objects、cad.hide_objects、cad.isolate_objects、cad.show_all、cad.update_document、cad.list_layers、cad.create_layer、cad.update_layer、cad.set_current_layer、cad.assign_layer、cad.delete_layer、cad.select_objects、cad.create_planar_surface、cad.create_revolve_surface、cad.create_loft_surface、cad.create_sweep_surface、cad.create_patch_surface、cad.sew_surfaces、cad.trim_surface、cad.join_surfaces、cad.trim_surface_by_curve、cad.untrim_surface、cad.offset_surface、cad.shell_surface、cad.network_surface、cad.fillet_polysurface_edges、cad.blend_polysurface_edges、cad.blend_polysurface_surfaces、cad.create_nurbs_surface、cad.edit_surface_poles、cad.get_polysurface、cad.capture_polysurface、cad.extract_polysurface_faces、cad.explode_polysurface、cad.split_polysurface、cad.rebuild_polysurface、cad.list_blocks、cad.create_block、cad.insert_block、cad.explode_block、cad.open_block_definition、cad.save_block_edit、cad.cancel_block_edit、cad.fillet_body、cad.chamfer_body、cad.shell_body、cad.offset_body、cad.thicken_body、cad.section_bodies、cad.list_bodies、cad.export_3dm、cad.import_3dm、cad.export_dxf、cad.import_dxf、cad.untrim_surface_face、cad.match_surface
