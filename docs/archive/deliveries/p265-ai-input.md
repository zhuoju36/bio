# P265：AI 输入框只留输入框 + 斜杠命令

状态：已实现并通过真机验收。范围只覆盖 AI 面板输入条（`bio-plugin-ai`），
不涉及 3D/Canvas、命令行的执行语义或 dock 的其他标签。

## 1. 问题

AI 输入框右侧原来堆了 7 类控件：发送/停止按钮、计划模式按钮、队列模式按钮、
折叠条状态按钮、上下文 chips、`/ 指令` 提示。它们做的是同一件事——把"输入框
里能做的事"重复画在输入框外面，挤占 38px 的常驻条；运行中还会变形成停止按钮，
让"发送"和"打断"共用同一个位置。

P265 的裁决：**输入框就是唯一的输入控件**。模式切换与打断改走斜杠命令，
Enter 始终是"发送/入队"，不再随运行状态变形。

## 2. 行为

### 2.1 输入条

- 只保留 `.bio-ai-input`；发送、停止、计划模式、队列模式、状态按钮、上下文
  chips、斜杠提示、单位提示全部移除；
- 输入框与命令输入框 `.bio-cmd-dock-input` 完全一致：11px 等宽字体、1.6 行高、
  `1px 2px` 内边距、无边框；`.bio-ai-form` 与 `.bio-cmd-dock-input-row` 同高
  （20.59375px @1440×1000），AI/命令标签内容区同高（195px）；
- **Enter 发送**：空闲时开一轮；running 时仍按现有队列语义提交
  （`followup` 结束后发送 / `steer` 下一步注入），不弹按钮、不阻塞输入。

### 2.2 斜杠命令

输入首字符 `/` 立即打开 `role=listbox` 下拉；继续输入按命令名前缀过滤；
`↑/↓` 移动高亮（同步 `aria-activedescendant`），`Enter` 执行，`Esc` 只关下拉
（不取消 turn、不收起抽屉、不清输入）。下拉打开时不走历史召回。

命令执行后清空输入框，命令文本**绝不**作为消息发给模型；未知命令也只写一行
提示并吞掉输入。

| 命令 | 行为 |
|---|---|
| `/plan` | 切换计划模式；对话区写一行「已开启/已关闭」，输入框 `aria-description` 与下拉描述同步当前状态 |
| `/steer` | 切换下一条入队指令的模式（结束发送 ↔ 下一步注入），并写状态提示 |
| `/stop` | 停止当前 turn（已执行的写不回滚）；空闲时提示"没有运行中的 turn" |
| `/clear` | 清空对话、队列、提案/计划草稿与本地会话 id；模型上下文同步清空 |
| `/help` | 列出全部命令与键盘用法 |

`/clear` 运行中拒绝执行并提示先 `/stop`，避免在途 delta 写进刚清空的列表。
清空同时调用运行时 `clearConversation()`：消息历史、计划/任务、队列一起复位。

### 2.3 无障碍

- 输入框：`aria-label`、`role=combobox`、`aria-autocomplete=list`、
  `aria-expanded`、`aria-controls`、`aria-activedescendant`；
- 下拉：`role=listbox`，每项 `role=option` + `aria-selected`；
- 下拉打开时 `Esc` 在 input 的 keydown 里关闭并 `preventDefault/stopPropagation`，
  另有一次性守卫拦住 document 上的同一次按键，保证"只关下拉"。

## 3. 实现

- `packages/bio-plugin-ai/client/panel.js`：移除输入条按钮/chips/状态 DOM 与
  相关监听；新增斜杠命令元数据、下拉渲染/过滤/键盘处理、`/plan` `/steer`
  `/stop` `/clear` `/help` 执行器；`clearConversation` 统一清空路径；
- `packages/bio-plugin-ai/client/runtime.js`：新增 `clearConversation()`，
  运行中拒绝，复位消息/计划/任务/队列并同步空消息快照；
- `packages/bio-plugin-ai/client/styles.js`：输入框对齐命令输入框；新增斜杠
  下拉样式（全部走 token）；删除已移除控件的死样式；
- 命令行的行为、dock 高度共享逻辑（ca713410）均未改动。

## 4. 验收

```bash
pnpm run build
pnpm run typecheck
pnpm run check:styles
node docs/ui-mockups/real/p265-acceptance.mjs
```

`p265-acceptance.mjs` 自起演示服务（端口 5299，arch-scheme，假模型），
**63/63** 断言覆盖：

- 输入条只有输入框（form 内可见子节点仅 INPUT），无按钮/chips/状态/提示；
- `aria-label`、combobox/listbox/option、aria-expanded/activedescendant；
- `/` 立即打开、`/pl` 过滤、↑↓ 高亮、Enter 执行、Esc 只关下拉；
- `/plan` 状态开关与对话提示、`/steer` 入队模式、`/help` 全量命令；
- 未知命令提示且不调用模型；Enter 发送；running 中 Enter 按 steer 入队；
- `/stop` 中止 turn；`/clear` 清空对话/队列且下一轮模型上下文只含新消息；
- 输入框 font/line-height/padding/border/height 与命令输入框完全一致；
  AI 输入行 = 命令输入行，AI 标签内容区 = 命令标签内容区；
- 0 pageerror / 0 非预期 console error / 0 原生 dialog。

日志：`docs/ui-mockups/real/p265-verify-log.txt`（PASS 63/63）。

回归：

| 脚本 | 结果 | 说明 |
|---|---|---|
| `p235` | PASS 81/81 | 高度断言改为"AI 与命令共用同一持久化高度"（ca713410 的契约） |
| `p243` | PASS 53/53 | AI 抽屉浅色主题不受输入条改造影响 |

## 5. 已知限制

- 斜杠命令只有 5 条固定命令，不支持带参数（如 `/plan off`）；模式切换按"再执行
  一次"反相；
- 清空会话不回滚已执行的写操作（与 `/stop` 的语义一致），需要时用命令 `undo`；
- 非 dock 宿主（旧 38px AI 条）仍保留抽屉/菜单的 fixed 浮层路径，真机验收只覆盖
  dock 模式；该路径由同一份代码与单测覆盖。
