# P312：三维 CAD 选择/实体/SDF 与 11 项 UI 改进

> 分支 `fix-cad3d-selection-main`，基线 `main@b21cf158`。
> 真机验收：[`p312-acceptance.mjs`](../../ui-mockups/real/p312-acceptance.mjs)，
> 日志 [`p312-verify-log.txt`](../../ui-mockups/real/p312-verify-log.txt)，**68/68 PASS**。
> 回归：p235 73/73、p289 105/105、p295 54/54、p301 65/65、p302 64/64、
> p304 97/97、p305 66/66、p306 59/59、p307 72/72。

## 1. 逐项落地

### Bug

| # | 问题 | 实现 |
|---|---|---|
| 1 | 左栏图层显隐无效 | 复核链路 `eye → session.updateLayer → GeoStore.visible → effectiveGeoStyle → 视口重建`；小文档逐对象与 ≥256 曲线合批两条路径都真机断言。**本环境未复现失效**（隐藏后 `objectVisual(id) === null`，重新显示恢复），没有为了“修过”而改语义；P312 验收把它钉成回归项。 |
| 2 | 实体只能点选 | ① 框选：`geo-viewport.selectByRect` 增加实体世界 AABB 的 8 角投影（窗口/交叉），`handleBoxSelect` 把命中 bodyId 写回 `session.selectBodies`，替换语义下没命中就清空；② Gumball：文档选择为空时由 `externalGumballProvider` 提供实体目标，拖拽预览改 three 对象、松手走 `/api/solid/transform`（translate/rotate/scale→等效平移）并重新 tessellate；③ 删除：Delete 键与 `cad3d.geo.delete` 在只选中实体时直接 `disposeBody`，不再报“没有选中对象”；④ 树显隐：模型树新增「三维实体」分区，眼睛 `setBodyVisible`（客户端显示态，不删内核几何），隐藏后不画、不可拾取。 |
| 3 | SDF 只渲染不可操作 | 模型树新增「SDF」分区（行/眼睛/选中）；框选把 SDF 预览纳入命中；Gumball 以 SDF 预览包围盒为中心，平移/旋转/缩放包成 `translate(-c) → rotate/scale → translate(c)` 后重新 `preview()`；Delete 删除客户端 SDF 对象；隐藏对象的预览不再渲染；没有预览时明确提示“先预览，否则不能框选/拖动”，不画假手柄。 |
| 4 | 轴字母底色不透明 | `geo-gizmo.buildLabel` 不再画 `--bio-panel` 圆角底/边框，画布保持透明；`SpriteMaterial` 加 `alphaTest: 0.05` 裁掉半透明边缘。`viewportDiagnostics().gizmoLabels` 用**同一张贴图**读角落 alpha 供验收（实测 0）。 |
| 5 | DXF 后曲线无高亮 | 复核 `session.importDxf → selectMany(ids) → objectVisual`；LINE/多段线/CIRCLE 三条曲线导入后 `selected=true`、取消后恢复基色。**本环境未复现无高亮**；P312 把它钉成验收项（含颜色前后不同），没有改高亮实现。 |

### 改进

| # | 要求 | 实现 |
|---|---|---|
| 1 | 各处标签页统一 | `bio-ui/styles.ts` 定义共享 `.bio-tab-base` 度量（字号 `--bio-font-md`、内边距、激活色），左栏/底栏/功能区按钮共用该类；右栏沿用 `.bio-tab`。P316 起已进一步统一为单一 `.bio-tab`（见 `docs/p316-tabs-layers.md`），本行保留 P312 当时的记录。 |
| 2 | 图层内联改名/颜色 | 图层行双击或 ✎ → 行内 `input`；色块 ◐ → 行内 `<input type=color>`；编辑态存 `inlineLayerEdit`，会话 emit 重建 DOM 后原位恢复（不会闪掉），提交走同一条 `updateLayer` undo，不打开对话框。 |
| 3 | 移除底栏 F2 最大化 | 删除 `shell.ts` 的 F2 监听、`dock.toggleMaximized/isMaximized` 状态与实现、命令栏 F2 文案；F2 不再改变底栏高度（验收前后 230px）。 |
| 4 | 变换提示对齐 Rhino / 移除移动点 | 移动/复制/旋转/缩放/镜像/阵列提示统一为「选取要…的对象：预选直接执行，否则先进入选择；…」；删除独立的「移动点」命令、动作、对话框与 Ribbon 条目（批量「移动…」保留，命令语义未改）。 |
| 5 | 不显示“已执行：xxx” | `executeCommandById` 成功时 `output: ''`；命令结果仍由命令自己 notify/对话框表达，命令栏不再回显伪结果。 |
| 6 | 移除收起按钮 | 底栏 dock 的「收起」按钮、右栏槽位头的「−」按钮移除；状态栏「左栏/右栏/底栏」开关保留，且底栏开关改为直接 `dock.toggleCollapsed()`（之前只折空的 bottom 槽位，看起来没反应）。 |
| 7 | 左栏模型最后、默认图层 | `BROWSER_TABS` 改为 图层→组→块→注释→视图→模型，默认 `activeTab='layers'`。 |
| 8 | 主题默认跟随系统 | `readStoredTheme` 缺失/非法/读失败回退 `system`；`index.html` 首屏脚本同步改；显式选过的 dark/light 不受影响。 |
| 9 | Ctrl+A 全选对象 | 文档级 `onSelectAllKeyDown`：非输入框/对话框时阻止默认页面选择，调用与命令「全选」同一个动作；验收断言 `selectedIds>0` 且 `window.getSelection()===''`。 |
| 10 | 提示改视图顶部中间 | `.bio-toasts` 从 `right/bottom` 改为 `top:142px; left:50%; translateX(-50%)`，淡出方向上移；仍只做短暂回执，不挡操作。 |
| 11 | 移除网格导入/导出 Ribbon 入口 | `ribbon-layout` 的 `cad3d-mesh-exchange` 组标 `hidden: true`，布局覆盖时命令带 `hidden` 不渲染；命令本身保留给命令行/AI（不改变既有命令语义）。 |

## 2. 关键实现位置

- 选择/框选：`packages/bio-plugin-cad3d/client/geo-viewport.js`（`selectByRect` 实体 AABB、SDF bounds）、`index.js`（`handleBoxSelect` / `handleExternalTransformCommit`）。
- 实体：`client/session.js`（`disposeBody` / `transformBody` / `setBodyVisible`）、`client/viewport.js`（transform 后网格引用变化时重建 entry、`bodyInfo`/`bodyObjects`）。
- SDF：`client/geo-sdf-session.js`（`setVisible`、对象 `visible`）、`client/index.js`（SDF 优先的外部 Gumball、隐藏预览）。
- 树：`client/geo-browser.js`（实体/SDF 分区、内联编辑、`inlineLayerEdit`）、`client/geo-browser-model.js`（页签顺序）。
- UI：`packages/bio-ui/src/{styles,shell,dock,theme,types}.ts`、`packages/bio-ui/src/{theme.test}.ts`、`examples/bio-demo-web/public/index.html`。
- 命令：`client/geo-commands.js`（删移动点）、`client/geo-edit-commands.js` / `geo-mirror-array-commands.js`（Rhino 提示）、`client/index.js`（删除/全选/命令回显）。

## 3. 需产品确认 / 决策

1. **Bug 1 与 Bug 5 在本环境未复现**：链路与真机断言都通过。若用户机器仍复现，请附 `objectVisual(id)`、`batchInfo()`（图层）或 DXF 实体 kind/`state.selectedIds`（高亮），再按现场数据定位；本轮没有改这两条链路。
2. **“网格导入/导出功能移除”只移除 Ribbon 入口**：命令 `cad3d.geo.mesh-import/export` 仍保留给命令行与 AI（避免破坏既有命令语义与 AI 工具手册）。若要求连命令/AI 工具一起删，需要同步删 `cad.mesh_import/export` 与手册计数，范围更大。
3. **实体/SDF 的 Gumball 优先于转换命令**：`cad3d.edit.move/rotate/scale/copy` 仍是文档对象命令；实体/SDF 的移动/旋转/缩放通过 Gumball（Rhino 式手柄）完成。若要求这些命令也能直接作用于实体/SDF，需要为它们开独立对话框，属于下一批交互。
4. **多选 SDF**：SDF 会话仍是单对象选择（与 P301 一致）；框选/树选中取第一个命中，不做多选集合。

## 4. 验证命令

```bash
pnpm run build
pnpm run typecheck          # 0
pnpm run check:styles       # 0 新增违规
pnpm test                   # 1567 pass / 0 fail / 14 skip（既有 skip）
node docs/ui-mockups/real/p312-acceptance.mjs   # 68/68 PASS
node docs/ui-mockups/real/p301-acceptance.mjs   # 65/65 PASS
node docs/ui-mockups/real/p302-acceptance.mjs   # 64/64 PASS
node docs/ui-mockups/real/p235-acceptance.mjs   # 73/73 PASS
```

回归实跑：p289 105/105、p295 54/54、p304 97/97、p305 66/66、p306 59/59、p307 72/72。
