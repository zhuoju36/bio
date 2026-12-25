# P186 CPlane 工作平面 + 命令行（M7 收尾一）

> 状态：**完成（2026-11-29）**
> 关联：[p184-interaction.md](p184-interaction.md)、[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M7。
> 验收：`docs/ui-mockups/real/p186-acceptance.mjs`（85 断言全通过）。

## 1. CPlane

- 纯函数 `geo-cplane.js`：World/Top/Front/Right 预设（右手正交 `normal=x×y`）；
  `normalizeCPlane`、`cplaneFromPoints`（退化/共线返回原因）、`projectPointToCPlane`、
  `cplaneToWorld`、`pickRayToCPlane`、`cplaneGridSegments`、`cplaneLabel`；
- 视口：网格从世界 XY 改为 CPlane 网格（Front/Right 竖立）；所有屏幕射线拾取/网格吸附落当前 CPlane；
- 命令：`cad3d.cplane.world/top/front/right/reset`；状态栏「工作平面：World XY/Top/Front/Right/自定义」；
- 调试钩子：`cplane()/setCPlane(plane)/cplanePreset(name)`。

## 2. 命令行

- 视口底部浮层：`` ` `` 或 `:` 唤起，Enter 执行、Esc 关闭、↑/↓ 历史、`?` 列命令、`?co` 前缀过滤；
- 17 组别名：`l/line`、`pl/polyline`、`c/circle`、`a/arc`、`e/ellipse`、`s/spline`、`p/point`、
  `m/move`、`co/copy`、`ro/rotate`、`sc/scale`、`d/del`、`u/undo`、`r/redo`、`ze/zoom`、`sa/selectall`、`cp/cplane`；
- 执行复用已注册命令 `run`，先查 enabled/disabledReason；未知命令/禁用提示原文；
- `data-role="cad3d-commandline"` 供验收；调试钩子 `commandLine.open/close/run/history`。

## 3. 实测（p186 85/85）

- 初始 World XY；切 Front 后网格竖立，画布拾取折线顶点 **|y| = 0**（XZ 平面）；
  切 Top 后折线 **|z| = 0**（XY 平面）；Right 法向 [1,0,0]；
- 命令行 `` ` ``/`:` 唤起；`l` 进入直线拾取、`c` 进入圆、`ze` 缩放、`?` 17 条命令表、`zzz` 未注册提示、↑ 历史；
- 0 pageerror、0 非预期 console error。

## 4. 边界

- 三点构造只有纯函数（无交互入口）；CPlane 自定义命令未做 UI；
- 命令行无自动补全下拉（只有 `?`/前缀过滤），无别名自定义；
- 斑马/剖切/显示模式等 M7 分析项仍未做。
