# 二维图纸（cad.*，cad-only）

> 二维图纸用 `cad.*` 工具改"用户眼前这张图"：先 `cad.get_state`，再建/改/标注；每次写调用都是**一步撤销**，保存是真实 DXF 文件路径。

二维图纸（`cad-only` profile）与三维 CAD（`arch-scheme`）是**并列**工作环境，不是同一个文档：同一个 `cad.get_state` / `cad.create_line` 在两边指各自的文档。本主题只讲二维。

## 先看再改

- `cad.get_state`：当前工具、选中 id、图元数、图层/隐藏、捕捉/正交/栅格开关、当前空间。
- `cad.query_entities`：按图层/种类/包围盒查 id；**不要猜 id**。
- `cad.intersections`：选中（或 ids）两两求交，只读；打断前先看交点在哪。
- `cad.layers` / `cad.layouts` / `cad.xref_list`：图层、布局视口、外部参照的只读快照。

## 画

| 目的 | 工具 | 说明 |
|---|---|---|
| 线段 | `cad.create_line` | 四个坐标 |
| 点/圆/弧/多段线/矩形/文字 | `cad.create_entities` | `kind` + 扁平坐标；矩形落成四条真实线段 |
| 文字内容修改 | `cad.update_text` | 空文字被拒绝（要删请 `cad.delete`） |

## 修改（都是一步撤销）

- `cad.move` / `cad.copy` / `cad.rotate` / `cad.scale` / `cad.mirror` / `cad.delete`：按 id 或当前选中。
- `cad.array_rect` / `cad.array_polar`：阵列。
- `cad.break`：给 `at=[x,y]` 单点打断，或 `between=[[x,y],[x,y]]` 删两点之间。
- `cad.trim` / `cad.extend`：点在 id 图元上的位置要被删/被延伸；边界默认其余可见图元，可给 `boundaryIds`。
- `cad.fillet` / `cad.chamfer`：两条线的圆角/倒角。
- `cad.explode`：多段线炸成线段。
- `cad.divide` / `cad.measure`：定数/定距等分点。
- `cad.break_at_intersections` / `cad.batch_trim` / `cad.batch_extend`：走 draft-geom 内核；选中是目标、其余可见图元是边界。

## 图层

- `cad.create_layer` 新建并设为当前层；`cad.set_current_layer` 只切当前层。
- `cad.set_layer` 把选中图元改到指定图层；`cad.set_layer_visibility` 显示/隐藏。
- **隐藏图层不参与绘制、选择、捕捉**；移动前先确认目标层是可见的，否则 `cad.move` 会改到"看不见"的图元上。

## 标注（不是 DXF DIMENSION）

draft-rs 的读写契约里没有 DXF DIMENSION（读入落在 `other`、写出会明确报错），所以 `cad.annotate` 把标注落成**真实图元**：

| kind | 参数 | 结果 |
|---|---|---|
| `text` | `point` + `text` | 单行文字 |
| `linear` / `aligned` | `p1`、`p2`、`linePoint` | 尺寸界线 + 尺寸线 + 箭头 + 测量文字（线性按较长轴取水平/垂直；对齐沿两点连线） |
| `radius` / `diameter` | `center`、`radius`、`point` | 引线 + 箭头 + `R…` / `Ø…` |
| `angular` | `vertex`、`legA`、`legB` | 弧 + 两箭头 + 角度文字 |
| `leader` | `points` + `text` | 折线引线 + 末端横线 + 文字 |

标注**不与被标注对象关联**（AutoCAD DIMASSOC=0 口径）：改几何后尺寸文字不会自动更新，需要删掉重标。标注优先落到「标注」图层；没有该层时落到当前层。

## 布局 / 视口

- `cad.create_layout` 新建布局 / `cad.rename_layout` 重命名 / `cad.delete_layout` 删除（不可恢复）（自带一个铺满纸面、按模型范围自动定比例的视口）并切换过去。
- `cad.create_viewport` / `cad.update_viewport` / `cad.delete_viewport`：视口增改删；比例用 `"1:100"` 或 `0.01`。
- `cad.set_space`：`model` / `layout`（必要时给 `layoutId`）。
- **布局只存在于当前会话**：draft-rs 没有 DXF LAYOUT/VIEWPORT 表，保存/导出只写模型空间；`cmd:layoutExport` 在界面上会明确置灰，不伪造布局。

## 外部参照

- `cad.xref_attach`：从图纸目录读一张真实 DXF，只读显示并参与捕捉；文件缺失时服务端给"文件在哪、怎么办"的错误。
- `cad.xref_reload` / `cad.xref_unload` / `cad.xref_detach` / `cad.xref_bind`：重载、卸载（只隐藏）、移除记录、绑定（把参照图元变成普通图元，一次撤销）。
- 参照**不写入 DXF**（draft-rs 无 XREF 表）；需要随图保存就先 `cad.xref_bind`。

## 文件（真实路径）

- `cad.file_open`：从图纸目录打开 DXF，**替换当前图纸**（未保存改动会丢失，没有撤销）。
- `cad.file_save`：保存到当前文件；当前图纸来自夹具/没另存过时会明确失败，提示先另存为。
- `cad.file_save_as`：写到图纸目录并返回真实绝对路径；同名覆盖。
- 三个文件工具都是 `irreversible`：未确认调用会被拦下并返回 `requiresConfirmation`。

## 剪贴板 / 编组 / 捕捉

- `cad.clipboard`：`copy` / `cut` / `paste`（粘贴每次再偏移一点，避免完全重叠）。
- `cad.group`：`create` / `select` / `ungroup`；编组是当前会话的选择集，**不写 DXF**。
- `cad.set_snap` / `cad.set_ortho` / `cad.set_grid`：显式设值；`cad.set_snap` 至少给总开关或一个捕捉项。

## 常见坑

- **布局空间不能改模型几何**：`cad.annotate`、`cad.move` 等在布局空间会失败并提示先切模型空间；布局里只能改视口。
- **夹具图纸没有文件路径**：`cad.file_save` 失败是预期行为，不是工具坏了。
- **一次工具调用 = 一条撤销**：批量操作失败时不会留下半截改动；但布局/编组/参照是非图元状态，不受 undo 覆盖。
- **不要用像素坐标**：所有点都是图纸世界坐标；从 `cad.query_entities` 拿图元后按几何算。

## 相关工具（真实名）

`cad.get_state`、`cad.query_entities`、`cad.intersections`、`cad.create_line`、`cad.create_entities`、`cad.update_text`、`cad.move`、`cad.copy`、`cad.rotate`、`cad.scale`、`cad.mirror`、`cad.delete`、`cad.array_rect`、`cad.array_polar`、`cad.break`、`cad.trim`、`cad.extend`、`cad.fillet`、`cad.chamfer`、`cad.explode`、`cad.divide`、`cad.measure`、`cad.break_at_intersections`、`cad.batch_trim`、`cad.batch_extend`、`cad.layers`、`cad.create_layer`、`cad.set_current_layer`、`cad.set_layer`、`cad.set_layer_visibility`、`cad.annotate`、`cad.create_layout`、`cad.rename_layout`、`cad.delete_layout`、`cad.create_viewport`、`cad.update_viewport`、`cad.delete_viewport`、`cad.set_space`、`cad.layouts`、`cad.xref_attach`、`cad.xref_list`、`cad.xref_reload`、`cad.xref_unload`、`cad.xref_detach`、`cad.xref_bind`、`cad.file_open`、`cad.file_save`、`cad.file_save_as`、`cad.clipboard`、`cad.group`、`cad.set_snap`、`cad.set_ortho`、`cad.set_grid`、`cad.undo`、`cad.redo`、`cad.fit_view`、`cad.select`
