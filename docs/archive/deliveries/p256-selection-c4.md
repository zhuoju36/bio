# P256 命令选择双模式 C4：收尾（预选顺序 / 非法预选 / Select / 空格 / Backspace / 状态栏）

> 状态：**完成（C4 收尾）**
> 前置：C0（[p242-command-selection.md](p242-command-selection.md)）、C1
> （[p249-selection-c1.md](p249-selection-c1.md)）、C2（[p254-selection-c2.md](p254-selection-c2.md)）、
> C3（[p255-selection-c3.md](p255-selection-c3.md)）。
> 关联：底栏 dock（[p235](../ui-mockups/real/p235-acceptance.mjs)）、命令行
> （[p199-commandline2.md](p199-commandline2.md)）、交互绘制
> （[p236](../ui-mockups/real/p236-acceptance.mjs)）。
> 验收：`docs/ui-mockups/real/p256-acceptance.mjs`（**79/79**，0 pageerror /
> 0 非预期 console error / 0 原生 dialog）。

## 1. 本批目标

C0–C3 把“先选对象再执行”改成 `awaitSelection` 选择会话，并陆续接入多组/有序
选择（C2）与网格子对象、选择过滤器（C3）。四批各自在“限制”里留下了同一类
交互缺口——选择阶段还是一个“只能点选/框选 + Enter/Esc”的会话，缺少命令级
的**可操作出口**与**键盘习惯**：

| C0–C3 遗留 | C4 处理 |
|---|---|
| 选择阶段不支持 Backspace 撤最后一个候选（C0 遗留，C1/C2 重复记录） | **视口 / dock 两条键盘路径都能 LIFO 撤回**，零写入（§3） |
| 没有命令内“Select 重选”入口：选错一批只能 Esc 从头再来 | 提示行 **「Select 重选」chip** + 命令行 `select`/`sel`/`选择`/`重选`（§4） |
| 非法预选只有一句原因；用户要么整批重选，要么自己翻找是哪个对象 | **逐个列出非法项 + 「忽略无效项」/「Select 重选」**（§5） |
| 只有命令栏空输入 Space 能重复；焦点在视口时不行 | **视口 Space = 重复上一命令**（功能区入口也记入“上一命令”，§6） |
| 选择阶段只有 dock 提示行/视口窄条，状态栏仍显示“选中 N” | **状态栏「选择中：<命令>（第 x/y 组，已选 n）」+ 命令历史逐条记录**（§7） |
| 预选顺序只在“完全预选直接执行”时被验证过；撤回/重选/忽略后的顺序没有约束 | **顺序不变量**：撤回只去掉最后一个、忽略只剔除非法项、重选重排本组（§8） |
| C2 多组 + C3 子对象只有“子选择只读保留”一条兼容；两者完成语义没有边界 | **多步计划不启用子对象通道**（规范化时丢弃 `subObjects`，§9） |

## 2. 执行链不变

C4 只改**选择阶段**与“重复命令”的入口，写入路径一条没变：

- 功能区与命令行走同一个 `run`，仍是 `index.js` 的 `withCommandSelection`
  在布局覆盖后、注册前包一层；
- 完成时仍只调用一次原动作（删除/隐藏/布尔/放样/网格编辑…），因此“一条
  undo”不变；
- Backspace / Select 重选 / 忽略无效项都只改**客户端选择/子选择候选**，从不
  调用 `update`/`script`/`insert`；验收用历史深度 + 对象数/三角数断言零写入；
- 预选直接执行（`selectionPlanCandidateReason === null`）完全不进会话，行为与
  C0–C3 逐字一致。

## 3. Backspace：撤回最后一个候选

`geo-command-session.js` 增加 `backspace()`：

- **LIFO**：对象通道去掉 `ids` 最后一个；子对象通道去掉 `subSelections`
  最后一个，并把所属网格重新同步进对象选择（无候选时清空）；
- **零写入**：只 `setSelection`/`setSubSelection`（客户端状态），不碰文档；
- 多组时只撤**当前组**候选，已确认的前组、组号都不变（Esc 才是回退组）；
- 候选为空返回 `false`：不吞键，交回绘制会话（P236 的“撤上一点”）或浏览器默认；
- 两条键盘路径：
  - 视口焦点走会话的 window **捕获阶段**监听（与 Enter/Esc 同一处）；
  - dock 输入框空输入走 `onBackspace`（`index.js` 先问选择会话、再问绘制会话）；
- 历史记录：`已撤回最后一个候选：<id>（剩余 n 个）。` /
  `已撤回最后一个子对象候选：<档位> <网格>（剩余 n 个）。`

## 4. 命令内 Select 选项

Rhino 的选择阶段里 `Select` 是“重新给命令挑对象”的选项。C4 把它落到本会话：

- **提示行 chip「Select 重选」**：本组已有候选（对象或子对象）时出现；
- **命令行同义关键字**：`select` / `sel` / `选择` / `重选` / `重新选择`；
- 语义：清空**当前组**的对象与子对象候选、保留已确认的前组与组号、保持子对象
  模式/档位、不结束命令、不写文档；Esc 仍能整体恢复到进入前的选择；
- 历史记录：`已重新选择（Select）：第 x/y 组候选已清空（原 n 个），请重新点选/框选。`

“没有候选”时不显示 chip（没有“再选一次”的意义），但关键字仍然可用（等价于
清空）。未知文本仍按 C0 口径**静默取消**会话并交回命令解析，不会被误当成
选择参数。

## 5. 非法预选：忽略 / 重选 / 提示

进入会话时当前选择可能“部分合法”（例如布尔预选了一个点 + 一个网格）。C4：

- `invalidSelectionEntries(state, ids, selection)` 逐个列出非法候选
  （类型不符 / 已不存在 / 隐藏 / 锁定 / 命令 `check` 拒绝 / 多组里哪一步都放
  不进去），顺序 = 候选顺序；组级 `checkGroup` 说不清是哪个 id 的错，不列入；
- 提示行先显示**可读原因**（沿用 C0–C3 文案），并给两个出口：
  - **「忽略无效项（n）」chip**：把这些 id 从候选里剔除，其余候选**顺序不变**，
    会话继续；若剩余仍不合格，Enter 闸门照旧拒绝（不会悄悄执行）；
  - **「Select 重选」chip**（§4）：整体重选本组；
- 命令行 `ignore` / `忽略` / `忽略无效项` 与 chip 同义；
- 历史记录：`已忽略 n 个无效预选：<id>（<原因>）；…；剩余 m 个候选（顺序不变）。`
- 会话状态 `state()` 暴露 `invalid[]` / `invalidCount` / `canIgnore`，验收与
  状态栏可读。

## 6. Space 重复上一命令

- **视口 Space**：焦点在画布/body/视口容器上、且没有交互会话（选择/绘制/拾取/
  三点工作平面/网格预览）时，重复**上一命令**；与命令栏空输入 Space、AutoCAD
  的空 Enter 同一语义。
- **“上一命令”不区分入口**：`withCommandSelection` 包装的 `run` 一进来就把
  `command.id` 记进 dock / 浮层命令行的重复态，所以功能区按钮、状态栏、别名、
  调试直调都能被重复；命令栏自己的提交仍把用户原文（如 `d`）记为上一命令，
  两条记录在视觉上都是“刚才那条命令”。
- 实现上不复制写事务：视口 Space 走 `commandDockTab.repeatLastCommand()`（内部
  就是命令栏的 `submit()`），写事务闸门、运行中徽标、历史回显、重复态完全同
  一条路径；没有 dock 的旧宿主退回浮层命令行 / `submitCommandLine`。
- 保护：焦点在输入框/对话框/按钮/可编辑区、`event.defaultPrevented`、带
  Ctrl/⌘/Alt、或已有交互会话时都不接管 Space（按钮的原生 Space 激活、文本
  输入里的空格、绘制会话的输入语义都不变）。

## 7. 状态栏 / 命令历史记录选择阶段

- **状态栏**：`cad3d.geo.selection-status` 在 `awaitSelection` 期间显示
  `选择中：<命令> 第 x/y 组 · 已选 n 个`（子对象通道显示 `子对象 n 个`），
  tone = `info`；title 复制提示行 + 键盘说明（Enter/Esc/Backspace/Select），
  取消/完成后自动回到 `选中 n（…）` / `选择：无`。
- **命令历史**（dock 消息区）逐条记录选择阶段：进入（含预选数/非法原因）、
  组推进/回退、忽略无效项、Select 重选、Backspace 撤回、选择未通过原因、
  完成（含“已按 n 组…”）、取消（零写入）。同一句话不重复刷屏；
  dock 已经用 `output` 回执的路径（空 Enter 完成、`x` 取消、`select` 关键字）
  会话不再重复写一条。
- 实现：`createGeoCommandSelection({ record })` 注入 `commandDockTab.appendMessage`；
  纯状态机不 import DOM，Node 单测直接断言记录序列。

## 8. 预选顺序保留（Loft / 布尔）

C2 已保证“完全预选直接执行”时顺序 = 预选顺序；C4 把顺序变成**贯穿编辑动作
的不变量**：

- 撤回只去掉**最后一个**候选，前面顺序不动；
- 忽略无效项只剔除非法 id，合法候选的组内顺序不动；
- Select 重选只重排**当前组**（清空后重新点选），前组已确认顺序不动；
- 完成时仍按 `groups.flat()` 写回 `selectedIds`：布尔 a = 第 1 组、b = 第 2
  组；放样 `sections` = 选择先后；扫掠轨道/轮廓、修剪曲面/切割曲线同理。
- 验收覆盖两条混合路径：
  - 布尔：预选 1 个网格（第 2 组从空开始）→ 阶段补选 → a/b = 预选在前；
  - 放样：预选 1 条截面 → 点选/Shift 追加到 3 条 → Backspace 撤回第 3 条 →
    补回 → 对话框 `截面顺序：1. A；2. B；3. C`。

## 9. C2 + C3 交互边界

C3 的子对象通道只有一个完成语义：“有子对象候选 → 校验 → 执行”；C2 的多组
语义是“确认本组 → 下一组 → 最后一组才执行”。两者混用会出现“第 1 组选完面
就执行、第 2 组永远问不到”的半吊子状态。

C4 把边界写进 `normalizeSelectionPlan`：**多步计划的每一步丢弃 `subObjects`**
（保留对象通道与其它字段）。因此：

- 布尔/修剪/放样/扫掠/连接（多步或单步 C2 命令）永远不会出现顶点/边/面
  chips，也不会因为某步声明 `required` 子对象而强制打开子对象模式；
- 已有子对象选择仍按 C2 的“只读保留”跨组/跨会话保留，命令结束后仍在；
- 删除、按边拆分、网格编辑等**单步** C3 命令不受影响（档位 chips、`required`
  自动切档、子对象计数都保留）；
- 将来真要做“多组 + 子对象”的命令，先在会话层补 per-group 子对象快照，再由
  本规则升级；当前没有这类命令。

## 10. 实施位置

| 文件 | 变更 |
|---|---|
| `packages/bio-plugin-cad3d/client/geo-command-session.js` | 新增 `invalidSelectionEntries`；会话新增 `backspace()` / `reselect()` / `ignoreInvalid()`、提示行 chips、`record` 历史、状态字段；多步计划丢弃 `subObjects`；Backspace 全局键 |
| `packages/bio-plugin-cad3d/client/geo-commandline-dock.js` | 新增 `markLastCommand` / `repeatLastCommand` / `appendMessage` |
| `packages/bio-plugin-cad3d/client/index.js` | 视口 Space 重复上一命令（全局监听 + 目标/会话闸门）；dock `onBackspace` 先问选择会话；命令 `run` 记录上一命令；选择状态项显示选择阶段；`record` 接命令历史 |
| `packages/bio-plugin-cad3d/client/test/geo-command-session-c4.test.js` | **新增** 13 条 C4 单测 |
| `packages/bio-plugin-cad3d/client/test/geo-command-session.test.js` | C0 用例的 chips 期望按 C4 更新（非法预选多两个出口） |

## 11. 验收与回归

`p256-acceptance.mjs`（**79 断言**，端口 5305，`BIO_PROFILE=arch-scheme`，
隔离 `/tmp/p256-arch-*`）覆盖：

- 命令 `d` 进入选择阶段、`lastCommand` 记录；视口 Space 重复并回显；功能区
  按钮也记成上一命令；选择阶段按 Space 不抢命令；Esc/零写入；
- Backspace：视口与 dock 两条路径各自撤回最后一个候选、候选为空不吞键、
  历史记录、零写入；重选后 Enter 只删剩余 1 个、一条 undo、撤销；
- 多组 Backspace：第二组撤回不换组、第一组已确认不受影响、a/b 组顺序；
- Select 选项：chip 与命令行 `select` 同义、只清本组、历史记录；重选后删除
  仍一条 undo；
- 非法预选（点 + 网格跑布尔）：逐项列出、可读原因、「忽略无效项」「Select
  重选」chips、忽略后候选清空且 a/b 顺序不变；
- 顺序保留：布尔“预选在前 + 阶段补选”、放样“预选 + 补选 + 撤回补回”的
  sections 顺序；
- 状态栏：选择中/组号/已选数量/取消后回“选择：无”；命令历史含进入、推进、
  撤回、重选、忽略、取消六类记录；
- C2+C3 边界：子对象模式下跑布尔（多组）不出现档位 chips、点网格走对象通道、
  子选择只读保留跨组与命令结束；单步删除仍有档位 chips 并能点选子对象；
- 0 pageerror / 0 非预期 console error / 0 原生 dialog；对象数与历史深度回到
  夹具值；截图 4 张。

回归（均 0 失败，日志见各自 verify-log）：

- p242（C0）76/76、p249（C1）148/148、p254（C2）104/104、p255（C3）61/61、
  p236（交互绘制）70/70。
- 单测：新增 `geo-command-session-c4` 13 条；`geo-command-session`* 全部通过；
  cad3d 全量 client 测试 **823/823**。

## 12. 限制

- Backspace 只撤“最后一个候选”，不做多级撤销栈（要撤多个就多按几次）；
  子对象通道按子对象列表顺序 LIFO，不按网格分桶。
- Select 重选只作用于**当前组**；多组想改前一组用 Esc 回退，没有“跳到第 1
  组”的入口。
- “忽略无效项”只修剪**逐 id** 的问题；组级 `checkGroup`（例如扫掠必须是 1 开
  放 + 1 闭合）仍只能整体重选。
- 视口 Space 的“上一命令”是命令 id/用户原文，不记录命令参数；参数化命令
  （`mesh.weld angle 30`）重复时会重新进入该命令的选择/对话框，不自动带参。
- 状态栏“选择中”复用 `geo-selection` 项；没有额外新增状态项，窄宽度下与
  “选中 n”互斥显示（同一时刻只可能有一种）。
- C2+C3 边界目前是“多步计划不启用子对象”；支持“多组 + 子对象”需要 per-group
  子对象快照，超出本批。
