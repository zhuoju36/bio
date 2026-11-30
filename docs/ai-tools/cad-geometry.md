# 三维 CAD 几何：文档对象、曲线、曲面、实体与 3dm 交换

> 先 `cad.get_state` 读当前文档，再按“点/曲线 → 曲面 → 实体”的顺序建；所有创建/编辑都记**一条 undo**，失败零写入，服务端原因原文返回。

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

所有“坐标 / 点 id 二选一”的参数在参数表里按数组声明；工具内部校验字符串 id，混用会被拒绝。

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

## 6. 实体（B-rep）

- `cad.list_bodies` 列出实体会话里的 bodyId（体积/质量/面数/三角数）与当前选中实体。**bodyId 不是文档对象 id**。
- 六种编辑：`cad.fillet_body`（圆角）、`cad.chamfer_body`（倒角）、`cad.shell_body`（抽壳）、`cad.offset_body`（偏移）、`cad.thicken_body`（加厚）、`cad.section_bodies`（截面）。
- 每个工具一次只处理一个操作，结果登记为 `brep-*` 并做三角化以便视口显示；不替换源 body、不写文档。内核拒绝（如“thicken 需要面/壳体”）时把 message 原文返回。

## 7. 3dm 交换

- `cad.export_3dm`：把当前文档导出为 `model.3dm` 并触发浏览器下载；只回 `{filename, bytes, warnings}`，**base64 不进上下文**。只读文档、可重复执行。
- `cad.import_3dm`：解析 3dm 并**整份替换当前文档**。旧文档与撤销历史都会丢失，`impact: irreversible`，AI 面板会先要求用户确认；失败原因（例如文件头校验失败）原文返回。
- 交换字节上限：解码后 ≤ 8 MB。

## 8. 失败与确认口径

- `impact: read` 直接执行；`reversible`（改内存文档、一条 undo）自动执行；`irreversible`（替换文档/删除）必须确认。
- 失败统一返回 `{ ok:false, error }`；参数问题可能附 `issues`。**同一个坏调用不要连试三次**，按 `error` 修正参数或改走只读工具确认现状。
- 删除对象 `cad.delete_objects` 是 `irreversible`：删除后撤销也拿不回 id 之外的引用关系，先读引用再删。

## 相关工具（真实名）

cad.get_state、cad.list_objects、cad.create_point、cad.create_line、cad.create_circle、cad.create_spline、cad.create_extrude_surface、cad.delete_objects、cad.run_script、cad.get_selection、cad.create_arc、cad.create_ellipse、cad.offset_curve、cad.trim_curve、cad.split_curve、cad.join_curves、cad.project_point、cad.intersect_curves、cad.move_objects、cad.rotate_objects、cad.scale_objects、cad.copy_objects、cad.list_layers、cad.create_layer、cad.update_layer、cad.set_current_layer、cad.assign_layer、cad.delete_layer、cad.select_objects、cad.create_planar_surface、cad.create_revolve_surface、cad.create_loft_surface、cad.create_sweep_surface、cad.create_patch_surface、cad.sew_surfaces、cad.trim_surface、cad.fillet_body、cad.chamfer_body、cad.shell_body、cad.offset_body、cad.thicken_body、cad.section_bodies、cad.list_bodies、cad.export_3dm、cad.import_3dm
