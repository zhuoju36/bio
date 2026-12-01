# P302 三维 CAD UI 打磨（11 项）

> 分支 `polish-cad3d-ui`（基于 `main@a9874d3a`）；真机验收脚本
> [`p302-acceptance.mjs`](p302-acceptance.mjs)，日志 [`p302-verify-log.txt`](p302-verify-log.txt)。
> 截图 `p302-dark.png` / `p302-light.png` / `p302-profile*.png` / `p302-narrow.png`
> 由脚本写到本目录（`*.png` 已被 `.gitignore` 忽略，不入库）。

## 逐项落地

| # | 要求 | 实现 |
|---|---|---|
| 1 | Gumball 屏幕恒定尺寸 | `geo-viewport.js` 的 `sizeGumball()` 改为按**手柄所在世界点沿视线方向的深度**换算世界尺寸；新增 `gizmo-layout.js` 的 `worldPerPixelAt()`（透视/正交/zoom），不再只看 orbit target 距离。 |
| 2 | 去掉「（绘制）」 | `geo-draw-commands.js` 的 8 条绘制命令标题改为「直线 / 多段线 / 点 / 圆 / 弧 / 椭圆 / 样条 / 控制点曲线」；命令 id 未变。 |
| 3 | UI 文字不可选中 | `.bio-shell` 统一 `user-select:none`；仅 `.bio-ai-chat`、`.bio-cmd-dock-history` 与输入控件 `user-select:text`。 |
| 4 | 专业切换按钮 | 「切换专业」对话框改为 4 个 Ribbon 风格大按钮同一行；当前项强调色实心 + `--bio-on-accent`，未选中用 `--bio-control-bg`/`--bio-text-dim`；全部 token 化，浅色主题不再写死深色。 |
| 5 | 文件页新建/另存为 | 小「新建」(`cad3d.geo.new`) 在功能区隐藏（命令保留给命令行）；新增「另存为…」对话框与 `POST /api/geo/save-as`，返回真实绝对路径，非法文件名/写盘失败原样报错。 |
| 6 | ~~三维交换 STL 小按钮~~（P308 已回退） | P302 曾新增 `cad3d.import.stl` / `cad3d.export.stl` 两个小按钮。用户裁决“只改小、不是新增”后，P308 已移除这两条入口与对应命令（不新增替代按钮）；网格页既有 `mesh.import` / `mesh.export` 保持不变。 |
| 7 | 管理页 | 新增「管理」页（编辑之后），独立承载图层/编组/块三组。 |
| 8 | 视图页可见性组 | 隐藏/隔离/显示全部/显示选中从编辑页移到视图页，独立「可见性」组。 |
| 9 | 顶部栏加高 | 功能区 132px（选项卡 28 + 内容 104）；多出的 10px 专供横向滚动条，滚动时 `70px` 列高不变、3 个 22px 小按钮一列完整可见。 |
| 9b | 命令栏提示 | 移除上方「提示文本 + 选项 chips」行；当前命令提示与选项统一写入输入框下方 `command-input-hint`，右侧「提示/选项」栏保留可点击 chips。 |
| 10 | 左栏顶部空白 | 无工作区时整行隐藏；有工作区时 `.bio-rail-top` 与右栏标题行同为 30px。P303 右栏四标签后，对齐口径是**左栏内容 ↔ 右栏标题行**（右栏内容体在标题行之下）。 |
| 11 | 去掉栏位快捷键 | 移除 `[`/`]`/F9/F10/F11 的栏位折叠绑定（状态栏按钮与右栏按钮保留）；i18n 的收起/开关 tooltip 不再显示快捷键。 |

## 验证

- `pnpm run build`、`pnpm run typecheck`、`pnpm run check:styles` 全 0；
- `node docs/ui-mockups/real/p302-acceptance.mjs`：**64/64 PASS**（含真实另存为落盘、浅/深色、窄窗滚动、Gumball 深度补偿、0 pageerror）；
- P308 复跑：**64/64 PASS**。STL 入口按用户裁决移除；「左/右栏内容顶边」断言按 P303 右栏四标签后的实际布局（左栏内容 ↔ 右栏标题行）修正，不再拿右栏体区去比。
- 回归：p235 73/73、p289 105/105、p294 62/62、p295 54/54、p297 126/126、p298 84/84。
  p235/p289/p297 的选项 chips 选择器随 9b 迁到右侧「提示/选项」栏（功能未减）。

## 需产品确认 / 说明

1. ~~**STL 入口是新增**~~：已由 P308 裁决并回退——文件页「三维交换」不再有 STL 按钮，网格导入/导出（`mesh.import` / `mesh.export`）仍是 STL 的既有入口。
2. **「四个专业按钮」按「切换专业」对话框实现**：仓库中只有这一处同时呈现全部 4 个专业；若指其它位置（例如顶栏常驻入口），需要产品指明。
3. **小「新建」是隐藏而非删除命令**：`cad3d.geo.new` 仍注册，命令行/旧验收可继续用；功能区不再渲染（新增 `RibbonCommand.hidden`）。
4. Gumball 的**世界尺寸**严格按深度补偿；透视投影下各轴的屏幕夹角会随位置变化，这是透视本身的性质，不是尺寸漂移。验收用「世界尺寸比 ≈ 深度比」+「屏幕投影差 <15%」双重断言。
