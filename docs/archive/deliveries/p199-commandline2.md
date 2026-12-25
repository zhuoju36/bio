# P199 命令行第二版（M7）

> 状态：**完成（2026-11-29）**
> 关联：[p186-cplane.md](p186-cplane.md)、[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M7。
> 验收：`docs/ui-mockups/real/p199-acceptance.mjs`（74/74）。

## 1. 自动补全
- 输入框上方绝对定位下拉（最多 8 条，不参与文档流）：别名 + 命令 id + 标题；
- 来源：内置别名 + 自定义别名 + 全部注册命令；前缀/包含、大小写不敏感；
- 排序：精确别名 > 精确 id > 精确标题 > 前缀别名 > 前缀 id > 前缀标题 > 包含；
- ↑/↓、Tab 回填、Enter 执行、鼠标点击；Esc 先关下拉再关命令行；IME 组合期不执行。

## 2. 重复命令
- 空输入 Enter 重复上一次 `ok && executed` 的命令文本；无历史给提示；
- `?`/未知/解析失败不覆盖上一命令。

## 3. 命令选项/子命令
- `cplane world|top|front|right|set|save|manage|list`
- `snap on|off|oneshot|settings|radius 5–30`
- `zoom extents|e`
- `display shaded|wireframe|ghost`
- `section on|off|offset ±50m|flip`
- `layer new <name>|current <id|name>|list|delete <id|name>`
- `alias <name> <commandId>` / `alias del <name>` / `alias list`
- `?` 选项索引、`?<command>` 标题+别名；非法选项给 usage，不执行。

## 4. 自定义别名
- localStorage `bio.cad3d.commandaliases.v1`：`{version:1, aliases:{name:commandId}}`；
- 名称小写 1–32、与内置冲突给原因、commandId 必须存在；损坏 JSON 下次添加重建；刷新后仍在；
- 调试钩子 `commandLine.dropdown()/aliases()/lastCommand()`。

## 5. 实测（p199 74/74）
- `cp` 候选、Tab/↓/Enter；空 Enter 重复 `ze`；
- `cplane top`、`snap off`、`zoom extents`、`display wireframe`、`section off`、`layer list`、`alias myline ...` 后生效；非法选项提示；
- 447 client tests；0 pageerror/0 非预期 error；无原生 confirm/prompt。

## 6. 限制
- section 复用对话框 applySectionValues；layer delete 复用面板确认对话框（有对象先选迁移层）；
- 异步命令后续失败不回滚 repeat 状态；
- 无宏/脚本文件、无命令历史持久化。
