# P90 CAD ribbon 迁入平台外壳功能区

分支 `feat-ribbon-cad`，基线 `main@5d81a0e`，验收端口 **5154**。
真机脚本 `p90-acceptance.mjs` 自起演示服务（隔离数据 `/tmp/p90-data`、
工作区 `/tmp/p90-workspace`），cad-only → struct → cad-only 全流程
**50 / 50** 通过；日志见 `p90-verify-log.txt`。

提交：分支 `feat-ribbon-cad` 的单个提交（代码 + 单测 + 本报告 + 截图 + 脚本 +
日志）；合并前由 CTO 复核该提交哈希。

## 1. 解决的问题

改造前 cad-only 实测（基线）同时存在两条功能区：

1. 外壳顶部 `.bio-shell-ribbon`：**固定渲染 8 个平台页签**（文件/建模/定义/
   荷载/分析/结果/视图/工具），cad-only 没有结构插件，后 7 个是空页签；
2. CAD 面板内部 `packages/bio-plugin-cad/client/ribbon.js` 画的
   `.bio-ribbon`（AutoCAD 风格：开始/绘制/捕捉/…），占内容区顶部。

用户看到两套按钮、结构页签与 CAD 工作区无关。本任务把 CAD 命令迁到**外壳
唯一的功能区**，CAD 面板只剩画布。

## 2. 外壳功能区：按 profile 的选项卡集合

### 2.1 空选项卡在 DOM 里不渲染

`packages/bio-ui/src/ribbon.ts`：

- 每个页签按"有没有命令"决定 `visible`；
- **空页签的按钮不挂进 `.bio-shell-ribbon-tabs`、面板不挂进内容区**
  （不是 CSS/`hidden` 藏起来——验收会直接数 DOM 文本，藏起来的节点同样算）；
- 命令注册/注销、`refresh()` 都重算可见性；
- 当前激活页变空 → 自动回退到"第一个非空页签"（没有则 `''`），并通过
  `onStateChange` 写回布局。

`keepEmpty` 是唯一例外：平台「工具」是宿主级常驻入口（当前命令由插件陆续补），
保留它可同时满足两条约束——struct profile 的 8 个页签不变、cad-only 的页签
集合是「文件 / 工具 + CAD 开始」（任务 B3）。

cad-only 最终页签（实测）：**开始 / 文件 / 工具**。
struct 最终页签（实测）：**文件 / 建模 / 定义 / 荷载 / 分析 / 结果 / 视图 / 工具**。

### 2.2 激活页规则

命令是装配期陆续注册的，不能让"谁先注册谁抢焦点"：

1. 用户在当前会话亲手点过的页签优先（`setActiveTab` 会标记 pinned）；
2. 否则用布局持久化的 `defaultTab`（它可能启动瞬间还没有命令，等可见后恢复）；
3. 否则落到**第一个非空页签**（cad-only 下因此默认是 CAD「开始」，而不是空结构页）；
4. 没有非空页签时才用第一个常驻页签。

初始化阶段不发 `onStateChange`，避免把"命令还没注册完"的临时落位写回布局。

### 2.3 注册 API

- `shell.registerRibbonTab(tab)` → `ribbon.registerTab`（重复 id 抛错，返回注销函数）；
- demo `app.js` facade：
  - `registerRibbonTab(tab)`；
  - `registerRibbonCommand(command)`（原有）；
  - `refreshRibbon()` → `shell.ribbon.refresh()`；
  - `api.profile`（`assemble()` 拿到 `/api/profile` 后挂上）。
- `RibbonCommand` 新增可选 `hint`（字符串），tooltip 组装成
  `标题（提示）（快捷键）`；CAD 的"指定起点与终点"这类提示不丢。

### 2.4 profile gating 与骨架占位

- CAD 页签在 **struct profile 不注册**（`cadRibbonAllowed`：
  `profile.capabilities.struct !== true`）。struct 的主面板是结构工作台，CAD
  视口不是主工作区，不该把 AutoCAD 页签塞进结构功能区；cad-only 注册。
- 任务描述里"`app.js` 无条件 `registerRibbonSkeleton(api)`"与当前基线不符：
  该调用在 `8ba9d85`（设置入口迁到文件页）时已被删除，只剩未使用的 import。
  本任务**删除死 import**，未恢复注册——恢复会把 9 条结构占位命令重新塞回
  struct 功能区，与"保持 struct 现有命令不变"冲突；cad-only 下不注册任何
  结构命令这一点已经由"空页签隐藏"实现。`ribbon-skeleton.js` 文件头已写明
  "当前未启用，再启用必须按 profile 判断"。

## 3. CAD 命令迁移（核心）

### 3.1 映射

新增 `packages/bio-plugin-cad/client/ribbon-commands.js`（纯映射，不碰编辑器/DOM）：

| 原注册表字段 | 外壳命令 |
|---|---|
| 命令 id `tool:line` | `cad.tool.line`（平台要求 `<plugin-id>.<name>`） |
| `tab` | 固定 `cad.start`（页签标题「开始」，order 10，排在平台页签前） |
| `group` / `RIBBON_GROUPS.label` | 同名分组 id + 显示名 |
| `label` / `icon` / `hint` | `title` / Inline SVG / `hint` |
| `kind === 'toggle'` | `size: 'small'`，并带 `checked` |
| 其它（含 `tool:*`） | `size: 'large'`（AutoCAD 大按钮） |
| — | `order = 组序号 × 100 + 组内序号` |

41 条命令 / 8 组：

| 组 | 按钮数 | 说明 |
|---|---:|---|
| 绘制 | 6 | 点/线段/圆/圆弧/矩形/多段线（大按钮） |
| 捕捉 | 10 | 对象捕捉 + 端点/中点/交点/圆心/象限/垂足/切点/最近点 + 正交（小按钮） |
| 编辑 | 10 | 选择/打断/修剪/延伸/圆角/倒角/删除/炸开/撤销/重做 |
| 变换 | 7 | 移动/复制/镜像/旋转/缩放/环形阵列/阵列 |
| 等分 | 2 | 定数等分/定距等分 |
| 批量 | 3 | 交点打断/批量修剪/批量延伸 |
| 视图 | 2 | 栅格/适应窗口 |
| 文件 | 1 | 导出 DXF |

`checked`：开关类读 `COMMANDS[id].get(state)`；工具类表示"当前工具"。
`enabled`：删除/变换/批量修剪延伸需选中；炸开需选中多段线；撤销/重做读
`canUndo/canRedo`；其余始终可用。禁用时 tooltip 给可操作原因。

### 3.2 状态桥

`packages/bio-plugin-cad/client/viewport.js`：

- 删除面板内 `createRibbon` + `wrapper.prepend(...)` + `RIBBON_STYLES` 注入；
- 删除 `client/ribbon.js`、`client/viewport/tabs.js`（唯一消费者已消失）；
- 新增 `window.__draftViewportApi` 方法：
  - `executeCommand(id)`：外壳按钮/快捷键/脚本同一入口，未知 id 返回 `false`；
  - `commandState()`：`{ ready, drawingLoaded, tool, snapEnabled, orthoEnabled,
    gridEnabled, snapOptions, selected, selectedPolylines, canUndo, canRedo,
    entityCount }`；
- `refresh()` 末尾派发 `window` 事件 `bio:draft-state-change`；
  插件在 `apply()` 里监听它并调 `api.refreshRibbon()`——视口随工作区重挂时
  新实例天然接上同一监听，不需要重新接线；
- 视口卸载时清空 `__draftViewportApi` 后再派发一次：外壳按钮立刻变成
  "图纸视口尚未就绪"，不会对旧视口有效。

视口未挂载时命令仍然**显示**（数据来自 `commands.js`，不依赖视口），但全部
禁用，tooltip =「图纸视口尚未就绪：请先打开一张图纸再使用 CAD 命令」；直接
执行 `run` 走 `api.notify` 同一条可读错误。

### 3.3 保留的能力

15 个 AI 客户端工具、快捷键（F3/F7/F8、Ctrl+A/S/Z/Y、Delete/Backspace、
Enter/Space、Esc）、右键菜单、夹点/框选/捕捉/正交/撤销重做/Fit/导出/图纸图层
全部走原代码路径；外壳按钮只是新增的第二入口（`executeCommand` → `handleCommand`）。

## 4. 测试

| 层 | 结果 |
|---|---|
| `pnpm test` 全仓 | **src 2773 / test 277 / workbench 770 / demo 538，全过**（基线 src 2767 / test 265 / workbench 770 / demo 538；新增 6 + 12 项） |
| `bio-ui` | `ribbon.test.ts` +5（空页签不渲染、激活回退、keepEmpty、空页签切换拒绝、hint tooltip）；`shell.test.ts` +1（`registerRibbonTab` 转发/显示/注销） |
| `bio-plugin-cad` | `ribbon-commands.test.js` 8 项（id/页签/分组/title/icon/hint/size/order、checked、enabled、无视口、run 映射、profile gating、构造错误）；`apply-ribbon.test.js` 3 项（cad-only 装配、struct 不注册、老宿主告警）；`viewport.smoke.test.js` +1（`executeCommand`/`commandState`/状态事件） |
| `pnpm typecheck` | 通过（含 21 个 test tsconfig 检查） |
| `pnpm build` | 通过 |
| i18n 覆盖率 | **63.7%**（门槛 63.3%）；CAD 新增文案进 `client/messages.js`（命名空间 `cad`），`bio-plugin-cad` 增加 `@building-in-one/bio-i18n` workspace 依赖 |

真机 `p90-acceptance.mjs` **50 / 50**：

- cad-only：`.bio-shell-ribbon` 1 个、`.bio-ribbon` 0 个、宿主槽位 1 个；
  页签 = 开始/文件/工具，无 建模/定义/荷载/分析/结果/视图；CAD 8 组 41 按钮；
- 用外壳按钮画线 → Ctrl+A → 删除按钮从禁用变可用 → 删除/撤销/重做；
- 捕捉按钮 ↔ F3、正交 ↔ F8、栅格 ↔ F7、Fit、右键菜单、Delete、Ctrl+Z 均可用；
- struct：8 个结构页签全部保留、无 CAD「开始」、`.bio-ribbon` 0；
- 切回 cad-only：页签恢复、无残留 ribbon、CAD 命令仍注册；布局持久化上次
  页签（struct 下点过「文件」），点「开始」即为全部 CAD 命令；
- 控制台除既有 `/api/struct/state` 503 外 0 error。

## 5. 截图

- `p90-01-cad-ribbon.png`：cad-only 首屏——唯一功能区，页签 开始/文件/工具，
  「开始」页 8 个 CAD 分组（绘制/捕捉/编辑/变换/…）；
- `p90-02-struct-ribbon.png`：切到 struct 后 8 个结构页签完整、无 CAD 页签、
  面板内无第二条 ribbon；
- `p90-03-cad-command.png`：经外壳「线段」按钮画线并 Ctrl+A 全选——「删除」
  「撤销」可用、画布 64/64 选中；
- `p90-04-switch.png`：「文件 → 切换专业」对话框（结构设计 / 仅 CAD（当前））。

## 6. 遗留 / 已知取舍

1. **struct profile 下 CAD 面板没有功能区入口**：按要求 struct 不注册 CAD
   页签；如果用户从主面板切到「图纸」面板，绘图命令只剩快捷键与右键菜单。
   后续若需要，应在"图纸面板成为活动主面板"时再注册/显示 CAD 页签（需要
   面板激活事件），而不是在 struct 常驻。
2. **既有 503**：cad-only 下 AI 面板在无结构数据源时回退请求
   `/api/struct/state`，服务端返回 503；基线 `main@5d81a0e` 同样出现，与
   ribbon 无关，本任务未改 AI 插件/服务端。
3. **「工具」页签常驻但为空**：为保住 struct 的 8 个页签与 cad-only 的
   文件/工具入口，平台把工具设为 `keepEmpty`；当前没有命令往里注册。
4. **CAD 内容宽于视口**：41 个按钮在 1600 宽下超出内容区，按既有机制整条
   功能区横向滚动（截图右侧被裁的是滚动区，不是丢失）。
5. `hint` 是 `bio-ui` 命令契约的新增可选字段；不影响既有插件的字符串标题。
6. `ribbon-skeleton.js` 保留但未启用；再启用必须按 profile 判断（文件头已写）。
