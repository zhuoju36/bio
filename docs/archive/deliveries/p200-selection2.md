# P200 选择过滤器 / 隐藏隔离 / 子对象（M7）

> 状态：**完成（2026-11-29）**
> 关联：[p184-interaction.md](p184-interaction.md)、[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M7。
> 验收：`docs/ui-mockups/real/p200-acceptance.mjs`（93/93）。

## 1. 选择过滤器
- `cad3d.select.filter` 选择过滤器…：`data-geo-dialog="select-filter"`，类型 checkboxes（点/线/多段线/圆/弧/椭圆/样条/修剪/偏移/平面/生成曲面/网格）+ 图层 select；
- 单击/框选/全选/反选均尊重过滤；被过滤对象不进入选择，点击给「被选择过滤器排除」；
- 状态栏「过滤器：类型 N/全部 · 图层 X/全部」；`filterIds` 纯函数可测。

## 2. 隐藏/隔离
- `cad3d.edit.hide` 隐藏选中、`show-selected`、`show-all`、`isolate`；
- 对象 `style.visible` 批量更新（一条 undo）；隐藏对象不画/不拾取/框选跳过；
- isolate 只改对象级可见，不改图层可见；show-all 恢复对象级 visible=true。

## 3. 子对象（网格面）
- `cad3d.select.subobject` 子对象模式开关；
- 单击网格 → Raycaster faceIndex + `faceOfTriangle` 映射面号，高亮三角形，状态「子对象：ms-1 面 N」；
- 再点同面取消；点其它对象退出子选择；过滤器/锁定/隐藏生效；Esc 清空；
- 本批只选择/高亮，不做子对象变换/删除。

## 4. 实测（p200 93/93）
- 过滤器只选曲线、按图层选；隐藏后不可拾取、undo 恢复；isolate 只显示选中；show-all；
- 子对象模式高亮网格面、状态/面板、Esc；过滤器排除/隐藏/锁定网格均正确拒绝；
- 468 client tests；0 pageerror/0 非预期 error。

## 5. 限制
- 子对象仅网格三角形面；曲线控制点/B-rep 边/面通用子对象未做（B-rep 面拾取仍是 M4 专用路径）；
- 过滤类型按 GeoObjectKind 分组，不是 Rhino 的“选择过滤器对话框 + 命名选择集”；
- hide/isolate 是对象级，不改图层。
