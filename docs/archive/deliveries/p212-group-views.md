# P212 编组 + 命名视图（编辑）

> 状态：**完成（2026-11-29）**
> 关联：[p184-interaction.md](p184-interaction.md)、[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md)。
> 验收：`docs/ui-mockups/real/p212-acceptance.mjs`（86/86）。

## 1. 编组
- 命令 `cad3d.edit.group`（`data-geo-dialog="group"`，名称 1..64，重名先确认并入）、`ungroup`、`select-group`；
- 借 `GeoStyle.group`（schema 保留的 deprecated 字段）承载用户组；一次 updateBatch 一条 undo；
- 选择：单击/框选命中组默认选中整组；Ctrl/⌘ 只切换单个成员；Shift 追加整组；组选择过隐藏/锁定/过滤器；
- 复制（偏移/镜像/阵列/剪贴板）统一改名 `组A（副本）`/`（副本 N）`，不与原组合并；
- 多选/整组删除走 script 事务一条 undo；属性面板「组」行；状态栏摘要含组名；
- 取消编组写空串墓碑（服务端 mergeStyle 不能删键），客户端把空串视为无组。

## 2. 命名视图
- localStorage `bio.cad3d.views.v1`：`{name,camera:{position,target,up,fov,zoom?,projection},displayMode?,createdAt}`；上限 50；
- 命令 `cad3d.view.save`（`view-save`）、`manage`（`view-manage` 加载/删除/当前徽标）、`list`；
- 视口 `cameraState()/setCameraState()`；加载后状态栏「视图：<name>」；手动旋转/缩放/预设视图后徽标回「视图：自由」；
- 视图状态不写文档、不占 undo；损坏 JSON 可重建；未知名称原文提示。

## 3. 实测（p212 86/86）
- 编组/单击整组/隐藏与过滤器截断/Ctrl 单选/移动/复制新组名/整组删除一条 undo/取消编组与撤销恢复；
- 前视+滚轮→保存「视角1」→重名覆盖→管理加载 position/target 误差 <1e-6→删除后列表空；
- 592 client tests；0 pageerror/0 非预期 error/0 原生 dialog。

## 4. 限制
- `GeoStyle.group` 是废弃字段，借用承载组；长期应升文档 schema；
- 命名视图是 localStorage 本机状态，不跨机器；projection 目前只有透视；
- 组无嵌套/组图层/组锁定；复制组名仅改名，不重建组层级。
