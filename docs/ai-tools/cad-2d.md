# 二维图纸（cad.*，cad-only）

> 二维图纸用 `cad.*` 工具改"用户眼前这张图"：先 `cad.get_state`，再建/改/标注；每次写调用都是**一步撤销**，保存是真实 DXF 文件路径。

二维图纸（`cad-only` profile）与三维 CAD（`arch-scheme`）是**并列**工作环境，不是同一个文档：同一个 `cad.get_state` / `cad.create_line` 在两边指各自的文档。本主题只讲二维。

## 先看再改

- `cad.get_state`：当前工具、选中 id、图元数、图层隐藏、对象级隐藏数（`hiddenObjectCount`）、捕捉/正交/栅格开关、当前空间。
- `cad.query_entities`：按图层/种类/包围盒查 id，每行带 `hidden`（对象级隐藏）；**不要猜 id**。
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

## 块（BLOCK / INSERT / 炸开 / 管理器 / 属性）

- `cad.blocks`：只读块定义清单（名称、图元数、顶层插入次数、嵌套引用数、是否被引用、匿名标记）。
  默认隐藏匿名块（`*D1` 等标注/填充产物），`includeAnonymous=true` 可查看；`query` 按名称/说明过滤。
- `cad.block_create`：把**选中图元**定义成块，并用一个真实 INSERT 替换选中集；块名省略时自动编号，重名/空选中被拒绝。
- `cad.block_insert`：在 `(x, y)` 插入一个块定义（真实 INSERT，带块名/比例/旋转）；块不存在时返回已有块名清单。
- `cad.block_explode`：炸开选中的块插入，按插入变换展开成普通图元（INSERT 被替换）。
- `cad.block_manage`：块管理动作（一次调用 = 一个撤销步）：
  - `rename`（`name`/`nextName`）：重命名并同步全部顶层/嵌套引用；
  - `delete`（`name`）：仅允许未被引用的块，被引用时返回可读拒绝；
  - `redefine`（`name`）：用当前选中图元重建定义，并替换成一个位于原基点的新插入；
  - `purge_anonymous`：清理未引用的匿名块；
  - `select_inserts`（`name`）：选中该块全部顶层插入并定位；
  - `edit`（`name`，或先选中一个插入省略 `name`）：隔离编辑块定义（**只支持一层**，深层嵌套只读）；
  - `save_edit` / `cancel_edit`：保存后全部插入联动刷新（一次撤销可回退整次编辑）；取消不改文档；
  - `set_attribute`（`insertId` 或当前唯一选中插入 + `tag`/`value`）：写回 INSERT 的 ATTRIB 值。

**块就地编辑（专用工具，推荐用这三条）**

块编辑是“进入隔离定义 → 用普通绘图/修改工具改定义 → 保存或取消”的会话流程。除 `cad.block_manage` 的 `edit`/`save_edit`/`cancel_edit` 外，也可以用三条语义单一的工具：

- `cad.enter_block_edit`（`block` 省略 = 当前选中的块插入）：进入块编辑，隔离显示块定义；**进入不写文档、不产生 undo**。只支持一层，已在编辑中会拒绝。
- 进入后，`cad.create_entities` / `cad.create_line` / `cad.move` / `cad.delete` 等普通工具作用于**块定义**而不是图纸（例如 `cad.create_entities` 建的新线只进定义）。
- `cad.save_block_edit`：把编辑后的定义写回，并联动刷新**全部插入**；整次编辑 = **一条 undo**（`cad.undo` 一次全回退块定义与所有插入）。
- `cad.cancel_block_edit`：丢弃本次改动，**文档与进入前逐位相同**，不产生 undo。

块定义与插入都是 DXF BLOCKS/INSERT，随保存持久化；块定义内部的图元不参与模型空间渲染（只有 INSERT 引用时才显示）。
INSERT 的 ATTRIB 随插入变换显示在视口里（只读文本）；属性值的编辑写回文档，保存后重开仍在。
块定义里的 ATTDEF 暂只读（本次不提供编辑）。

## 图层

- `cad.create_layer` 新建并设为当前层；`cad.set_current_layer` 只切当前层。
- `cad.set_layer` 把选中图元改到指定图层；`cad.set_layer_visibility` 显示/隐藏。
- `cad.set_layer_color` 设置图层颜色（`#rrggbb`）；`cad.layers` 的输出带 `color` 字段。
  **颜色是图纸数据**（P325）：随「保存」写进 DXF 图层表，重开同一张图颜色不变；
  读到的索引色（DXF ACI）会以 `#rrggbb` 显示、写回仍按索引色。
- **隐藏图层不参与绘制、选择、捕捉**；移动前先确认目标层是可见的，否则 `cad.move` 会改到"看不见"的图元上。
- 图层级与对象级是**两条并列真相**：`cad.set_layer_visibility` 只管图层，`cad.hide_objects` / `cad.isolate_objects` 只管对象；`cad.show_all` 只清对象级。

## 对象级隐藏 / 隔离 / 全显（视图状态）

- `cad.hide_objects`：隐藏 `ids`（省略 = 当前选中）。
- `cad.isolate_objects`：只显示 `ids`（省略 = 当前选中），其余对象级隐藏；用 `cad.show_all` 退出隔离。
- `cad.show_all`：**只清对象级隐藏**；图层级隐藏（`cad.set_layer_visibility` / `cad.layers`）是另一条真相，不会被它恢复。
- 三者都是 `impact: read`：隐藏是**视图状态**——不写 transaction、不进撤销栈、不写 DXF。`cad.undo` 不会恢复隐藏（历史深度也不变）；保存再打开也不会有隐藏残留。这与三维 `style.visible`（持久化文档数据、可 undo）**故意不统一**，见下节能力矩阵。
- 隐藏后不可点选/框选/捕捉：绘制、命中测试、框选、捕捉、全选都走 `visibleEntities()`，同时过滤图层级与对象级。隐藏会把被隐藏对象移出选中集（与隐藏图层同口径，避免"看不见却能动"）。
- 读侧：`cad.get_state` 给 `hiddenObjectCount`；`cad.query_entities` 每行带 `hidden`。**图层级隐藏的图元不出现在 query 结果里；对象级隐藏的会出现并标 `hidden=true`**，便于先认出 id 再决定是否 `cad.show_all`。
- 与图层隐藏同口径：用 `ids` 显式点名仍能让改动类工具处理隐藏对象（代码层不拦），但模型看不见它——改之前先 `cad.show_all` 或确认目标。

## 图纸单位（`$INSUNITS`）

- `cad.set_units`：设置当前图纸的单位，参数 `units` 是 **DXF `$INSUNITS` 代码**，只接受 `0..20` 的已定义值：`0` 无单位、`1` 英寸、`2` 英尺、`3` 英里、`4` 毫米、`5` 厘米、`6` 米、`7` 千米、`8` 微英寸、`9` 密耳、`10` 码、`11` 埃、`12` 纳米、`13` 微米、`14` 分米、`15` 十米、`16` 百米、`17` 十亿米、`18` 天文单位、`19` 光年、`20` 秒差距。
- **单位是图纸的解释语义，不是变换**：改单位**不会缩放任何已有图元**。要真正把毫米图换成米，请重画或显式缩放，然后再改单位。
- 一次调用 = **一个撤销步**（`cad.undo` 可回退）；相同值不写历史。保存后写回 DXF 头部 `$INSUNITS`，重新打开同一张图仍是该值。
- 非法值显式拒绝，错误码 `cad-invalid-units`：`99`、`-1` → 不在允许集；`3.5` → 必须是整数；`"mm"` 这类非数字走通用参数校验，不会执行。**不要**把像素/文字里的“mm”直接当参数传。
- 读侧：`cad.get_state` 的 `units` 是当前图纸单位代码；没有声明时按 `0`（无单位）报告。`0` 与“文件里没写”在 DXF 语义上同义，界面上按无单位处理即可。

**能力矩阵（与三维对照）**

| 能力 | 二维图纸（本 profile） | 三维（`arch-scheme`） |
|---|---|---|
| 图纸单位 | **支持**：`cad.set_units`（`$INSUNITS` 0..20），保存写回 DXF | **不支持改**：`units: 'm'` 是字面量，模型只支持米 |
| 文档级 `userStrings` / `userData` | **不支持**：DXF 没有该通道 | **支持**：三维文档级元数据工具（见 [cad-geometry](cad-geometry.md) 的 4.2） |
| 对象级元数据 | **不支持**：DXF 无对象通道 | 支持（4.1/4.2） |
| 对象级显隐 | **视图状态**：`cad.hide_objects` / `cad.isolate_objects` / `cad.show_all`；不写盘、不进 undo、隐藏后不可拾取 | **持久化文档数据**：`style.visible`（`cad.update_objects` 或同名便捷包装），一批一条 undo、随存档持久化 |

反过来三维也没有 `$INSUNITS` 这种“图纸单位”概念：它只有模型单位米。两边各自缺什么，是数据格式的能力边界，不是工具忘了注册。

## 标注（线性/对齐是真实 DXF DIMENSION）

P317 起 draft-rs 支持线性/对齐 DIMENSION，`cad.annotate` 因此分两类：

| kind | 参数 | 结果 |
|---|---|---|
| `text` | `point` + `text` | 单行文字 |
| `linear` / `aligned` | `p1`、`p2`、`linePoint` | **一个真实 `dimension` 图元**（`dimType` + 三个定义点 + 实测值 + 文字），DXF 往返不丢 |
| `radius` / `diameter` | `center`、`radius`、`point` | 引线 + 箭头 + `R…` / `Ø…`（真实 LINE/TEXT 组合） |
| `angular` | `vertex`、`legA`、`legB` | 弧 + 两箭头 + 角度文字（真实 ARC/LINE/TEXT） |
| `leader` | `points` + `text` | 折线引线 + 末端横线 + 文字 |

半径/直径/角度仍是几何组合：DIMENSION 的其它子类型（`radius` / `diameter` / `angular`…）schema 暂不支持，读入会归 `other` 并计入 `skipped`、写出会**显式报错**，所以不伪造那几种 DIMENSION。

标注**不与被标注对象关联**（AutoCAD DIMASSOC=0 口径）：改几何后尺寸文字不会自动更新，需要删掉重标。标注优先落到「标注」图层；没有该层时落到当前层。

## 布局 / 视口

- `cad.create_layout` 新建布局 / `cad.rename_layout` 重命名 / `cad.delete_layout` 删除（不可恢复）（自带一个铺满纸面、按模型范围自动定比例的视口）并切换过去。
- `cad.create_viewport` / `cad.update_viewport` / `cad.delete_viewport`：视口增改删；比例用 `"1:100"` 或 `0.01`。
- `cad.set_space`：`model` / `layout`（必要时给 `layoutId`）。
- **布局与视口是真实 DXF 对象**：随保存写入 LAYOUT / VIEWPORT（纸张尺寸取自文件，未知为 0）；模型几何只画在视口里，不复制到图纸空间。
- `cad.export_layout`：把当前图纸（含布局与视口）写成 DXF 并触发下载。

## 外部参照

- `cad.xref_attach`：从图纸目录读一张真实 DXF，只读显示并参与捕捉；文件缺失时服务端给"文件在哪、怎么办"的错误。
- `cad.xref_reload` / `cad.xref_unload` / `cad.xref_detach` / `cad.xref_bind`：重载、卸载（只隐藏）、移除记录、绑定（把参照图元变成普通图元，一次撤销）。
- 参照表（路径/名称/插入点/比例/旋转）**写入 DXF**；被参照文件的几何不合并进本图，需要变成普通图元时用 `cad.xref_bind`。
- 卸载（隐藏）是**会话级**：DXF 的 BLOCK_RECORD 没有 xref unloaded 位（那是 DWG 的 is_loaded），重开后参照自动加载。

## 文件（真实路径）

- `cad.file_open`：从图纸目录打开 DXF，**替换当前图纸**（未保存改动会丢失，没有撤销）。
- `cad.file_save`：保存到当前文件；当前图纸来自夹具/没另存过时会明确失败，提示先另存为。
- `cad.file_save_as`：写到图纸目录并返回真实绝对路径；同名覆盖。
- 三个文件工具都是 `irreversible`：未确认调用会被拦下并返回 `requiresConfirmation`。

## 剪贴板 / 编组 / 捕捉

- `cad.clipboard`：`copy` / `cut` / `paste`（粘贴每次再偏移一点，避免完全重叠）。
- `cad.group`：`create` / `select` / `ungroup`；编组写入 DXF 的 ACAD_GROUP 字典（成员是图元下标），随保存持久化。
- `cad.set_snap` / `cad.set_ortho` / `cad.set_grid`：显式设值；`cad.set_snap` 至少给总开关或一个捕捉项。

## 对象属性与元数据（本 profile 无工具）

- 二维图纸**没有**对象级 `userStrings` / `userData`，也没有**可持久化**的对象级 `style{color,visible,locked}`：DXF 的对象只有图层归属与几何/文字属性。颜色与锁定在**图层**上，用 `cad.set_layer_color` / `cad.layers`。
- 对象级**显隐**只有视图状态工具（`cad.hide_objects` / `cad.isolate_objects` / `cad.show_all`）：不写盘、不进 undo，见上节；它不改变 DXF 里任何对象属性。
- 因此本 profile **不注册**三维那套通用对象属性 patch 工具（见 [cad-geometry](cad-geometry.md) 的 4.1 与能力矩阵）。需要“改一批图元的名称/颜色/元数据”时不要去找它，按图层或 `cad.update_text` 处理；`cad.query_entities` 的输出也不会出现 `hasUserData` 字段。
- 图元级能改且**写盘持久**的属性只有：所属图层（`cad.set_layer`）、文字内容（`cad.update_text`）、文字/标注样式（属性面板或 `cad.annotate` 的样式参数）。

## 常见坑

- **布局空间不能改模型几何**：`cad.annotate`、`cad.move` 等在布局空间会失败并提示先切模型空间；布局里只能改视口。
- **夹具图纸没有文件路径**：`cad.file_save` 失败是预期行为，不是工具坏了。
- **文档写工具一次调用 = 一条撤销**：批量操作失败时不会留下半截改动；但布局/编组/参照是非图元状态，不受 undo 覆盖。**可见性三个工具（`cad.hide_objects` / `cad.isolate_objects` / `cad.show_all`）改的是视图状态，根本不进撤销栈**。
- **对象级隐藏不写盘**：`cad.hide_objects` 后保存 DXF 再打开，隐藏状态不会残留（DXF 没有可靠的对象级显隐通道）；需要“文件里也看不见”时请删除图元或按业务流程处理。
- **不要用像素坐标**：所有点都是图纸世界坐标；从 `cad.query_entities` 拿图元后按几何算。

## 相关工具（真实名）

`cad.get_state`、`cad.set_units`、`cad.query_entities`、`cad.intersections`、`cad.create_line`、`cad.create_entities`、`cad.update_text`、`cad.move`、`cad.copy`、`cad.rotate`、`cad.scale`、`cad.mirror`、`cad.delete`、`cad.array_rect`、`cad.array_polar`、`cad.break`、`cad.trim`、`cad.extend`、`cad.fillet`、`cad.chamfer`、`cad.explode`、`cad.divide`、`cad.measure`、`cad.break_at_intersections`、`cad.batch_trim`、`cad.batch_extend`、`cad.layers`、`cad.create_layer`、`cad.set_current_layer`、`cad.set_layer`、`cad.set_layer_visibility`、`cad.set_layer_color`、`cad.hide_objects`、`cad.isolate_objects`、`cad.show_all`、`cad.blocks`、`cad.block_create`、`cad.block_insert`、`cad.block_explode`、`cad.block_manage`、`cad.enter_block_edit`、`cad.save_block_edit`、`cad.cancel_block_edit`、`cad.annotate`、`cad.create_layout`、`cad.rename_layout`、`cad.delete_layout`、`cad.create_viewport`、`cad.update_viewport`、`cad.delete_viewport`、`cad.set_space`、`cad.layouts`、`cad.export_layout`、`cad.xref_attach`、`cad.xref_list`、`cad.xref_reload`、`cad.xref_unload`、`cad.xref_detach`、`cad.xref_bind`、`cad.file_open`、`cad.file_save`、`cad.file_save_as`、`cad.clipboard`、`cad.group`、`cad.set_snap`、`cad.set_ortho`、`cad.set_grid`、`cad.undo`、`cad.redo`、`cad.fit_view`、`cad.select`
