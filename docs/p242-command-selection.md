# P242 命令选择双模式 C0：`awaitSelection` 与统一 selection 元数据

> 状态：**完成（C0 试点：删除 / 隐藏 / 移动点）**
> 后续：C1（[p249-selection-c1.md](p249-selection-c1.md)）已把隔离、编组三条、
> 移到图层与移动/旋转/缩放/复制/镜像/阵列迁到同一套 `awaitSelection`；
> C2（[p254-selection-c2.md](p254-selection-c2.md)）把 `selection` 扩成多组/有序
> 选择计划，接入布尔、放样、拉伸/旋转/扫掠、按曲线修剪与连接；
> C3（[p255-selection-c3.md](p255-selection-c3.md)）再把网格子对象与选择过滤器
> 接入选择阶段，并把网格编辑命令的选择移出 `enabled()`；
> C4（[p256-selection-c4.md](p256-selection-c4.md)）收尾：Backspace 撤回最后候选
> （补掉 C0 遗留）、命令内 Select 重选、非法预选忽略/重选、视口 Space 重复上一
> 命令、状态栏/历史记录选择阶段。
> 关联：[p200-selection2.md](p200-selection2.md)、[p199-commandline2.md](p199-commandline2.md)、
> [p236 交互绘制](../ui-mockups/real/p236-acceptance.mjs)、[p235 底栏 dock](../ui-mockups/real/p235-acceptance.mjs)。
> 验收：`docs/ui-mockups/real/p242-acceptance.mjs`（76/76，0 pageerror / 0 非预期 console error / 0 原生 dialog）。

## 1. 为什么要拆“选择”与“可用性”

P200 起，删除 / 隐藏 / 隔离 / 移动点把“有选择”写进命令的 `enabled()`：
没选对象时按钮直接禁用，原因是「先选择一个几何对象。」。这符合“按钮可用性”
的旧习惯，但不符合 Rhino/AutoCAD 的命令语义——命令本身先启动，再在命令行
提示选择对象。用户因此必须先选对象、再找按钮，命令入口与选择入口被强行绑定。

C0 把两者拆开：

- 命令表用 `selection` **元数据**描述“需要什么对象”，不再把它写进 `enabled`；
- 命令执行时，当前选择已满足 → **预选直接执行**（语义与旧命令完全一致）；
- 不满足 → 进入 `awaitSelection` 选择阶段：点选 / 框选 / Shift 加 / Ctrl 减，
  Enter 完成、Esc 取消；Esc 只恢复进入前的选择，**零写入**；
- 完成时把候选写回会话选择，再调用原命令动作，因此写入路径与“一条 undo”
  都不变（删除多对象仍是一条脚本事务、隐藏仍是一条 `updateBatch`、移动点
  仍是原有绝对坐标对话框 + 一次 `update`）。

## 2. selection 元数据（统一口径）

```js
selection: {
  label: '点',        // 提示/错误里的对象名
  kinds: ['point'],   // 允许的对象类型；省略 = 任意类型
  min: 1,             // 至少几个
  max: 1,             // 最多几个；省略/0 = 不限
  action: '移动',     // “不能<动作>”里的动作名
  editable: true,     // 默认 true：隐藏/锁定对象不可用
}
```

规范化（`normalizeSelectionSpec`）对缺字段 / `null` / `NaN` / 负数 / `max<min`
只回落默认值，不抛异常；判定函数 `selectionSpecReason` 对畸形文档返回
“已不存在 / 请重新选择”，不会 TypeError。

本批试点：

| 命令 | selection | 行为 |
|---|---|---|
| `cad3d.geo.delete` | 任意可编辑对象，≥1，不限上限 | 无预选进入选择；预选直接删 |
| `cad3d.edit.hide` | 任意可编辑对象，≥1，不限上限 | 无预选进入选择；预选直接隐藏 |
| `cad3d.geo.move` | 恰 1 个点 | 无预选/选错类型进入选择；预选直接开对话框 |

`cad3d.edit.isolate` 仍保持 P200 的旧口径，本批未试点，避免顺手改到未验收命令。

## 3. 选择阶段交互

`geo-command-session.js` 是纯状态机（不 import three/DOM），`index.js` 只注入
视口、`geoSession` 与 dock 的 P235 prompt API：

- **点选**：无修饰替换候选；Shift 加选；Ctrl/⌘ 减选；点空白清空候选但留在
  选择阶段（Shift/Ctrl 点空白保持现状）。
- **框选**：沿用普通框选的窗口/交叉、编组展开与选择过滤器；类型不符的对象
  逐个排除并在提示里报数，不会让整次框选失败。无修饰替换、Shift 加、Ctrl 减。
- **类型非法重选**：点错类型时只更新提示（例如「选中的 cv-1 是直线，不是点；
  请重新选择点。」），已选候选不被吞掉，会话也不结束。
- **Enter 完成**：`selectionSpecReason` 做最后闸门；数量/类型不合格留在选择
  阶段并显示原因。
- **Esc 取消**：恢复进入前的选择，不调用原动作，不产生 undo；视口焦点与 dock
  输入框焦点两条路径都覆盖。
- **键盘焦点**：视口里按 Enter/Esc 时焦点通常在 canvas/body，会话用
  **window 捕获阶段**监听收键。AI 面板在 document 冒泡阶段会 preventDefault
  并收起抽屉（dock 模式下抽屉一直“可见”），冒泡收键会被挡掉（P242 实测）。
- **命令栏输入**：空 Enter = 完成；`x` / `esc` / `cancel` / `取消` = 取消；
  其它文本视为“用户想输入下一条命令”→ 静默取消本会话后交回命令解析。

dock 提示行走 P235 `setPrompt`：`删除：请选择几何对象（至少 1 个，已选 0 个）
— 点选/框选，Shift 加选、Ctrl 减选；Enter 完成，Esc 取消`，并给「完成 Enter /
取消 Esc」两个可点击 chips；完成后 `clearPrompt` 恢复默认提示。

## 4. 执行路径

- 功能区与命令行都走 `commands` 数组里的同一个 `run`：`index.js` 在
  `applyCadRibbonLayout` 之后、注册之前统一包一层 `withCommandSelection`。
- 预选满足：直接调用原 `run`（返回 Promise 的原有 pending 机制不变）。
- 预选不满足：先结束拾取/绘制/三点工作平面，再 `selectionController.start`；
  命令面板历史显示“删除：请选择…”，`close:false` 保持命令栏可用。
- 非选择类命令启动时静默结束仍在等待的选择会话，避免两个会话抢同一份指针事件。

## 5. 验收与回归

`p242-acceptance.mjs`（76/76）覆盖：

- 功能区删除/隐藏/移动点在无选择时**不禁用**；
- 删除：无预选进入 `awaitSelection`、P235 prompt/chips、点选替换、Shift 加、
  Ctrl 减、真实鼠标框选、Enter 完成删除 2 个点、一条 undo；
- 删除：预选 2 个点直接执行、同样一条 undo；
- 移动点：点线（类型非法）→ 提示并留在选择阶段；Enter 仍拒绝；重选点 →
  Enter → 原有「移动点」对话框 → 提交 → 一条 undo；
- 移动点：预选点直接开对话框；取消对话框零写入；
- 预选类型非法（选线执行移动点）：进入选择并先报原因，取消恢复原选择；
- 隐藏：无预选框选 2 个点 → Enter → 对象级隐藏 + 一条 undo；预选直接隐藏；
- Esc：视口焦点与 dock 焦点都零写入、恢复进入前选择、清提示；
- 命令行 `d` 进入选择阶段（不是“命令不可用”）；
- 0 pageerror / 0 非预期 console error / 0 原生 dialog。

回归：p232 67/67、p235 81/81、p236 70/70（详见对应 verify-log 与 p242 提交说明）。

## 6. 限制

- C0 只试点三条命令；其它“有选择才可用”的命令仍保持旧口径，等各自任务迁移。
- ~~选择阶段暂不支持 Backspace 撤掉最后一个候选（绘制会话有）；需要时再按同一
  会话接口补。~~ **C4（[p256-selection-c4.md](p256-selection-c4.md)）已补**：
  视口与 dock 两条键盘路径都能撤回最后一个候选（对象/子对象通道），零写入。
- 选择阶段不做“点选时预览拾取高亮”；候选只通过 `geoSession` 的选择高亮呈现。
- 移动点仍是“输入绝对坐标”的原语义，不是 Gumball/拖拽移动。
