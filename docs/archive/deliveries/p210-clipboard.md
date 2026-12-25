# P210 剪贴板：剪切/复制/粘贴（编辑）

> 状态：**完成（2026-11-29）**
> 关联：[p184-interaction.md](p184-interaction.md)、[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md)。
> 验收：`docs/ui-mockups/real/p210-acceptance.mjs`（76/76）。

## 1. 功能
- 命令：`cad3d.edit.copy-clipboard`「复制到剪贴板」、`cut-clipboard`「剪切」、`paste-clipboard`「粘贴」、`clipboard-clear`；
- 快捷键 Ctrl/⌘+C/X/V；输入框/对话框/可编辑区不抢；
- 内部剪贴板 localStorage `bio.cad3d.clipboard.v1`（可跨文档），不读写系统剪贴板；
- collect 闭包包含选中对象及依赖点、trimmed/offset source、曲面 profile/sections/path/boundaries；rootIds=选中；
- remap：按计数器分配新 id、依赖顺序重写引用、源层存在保留否则当前层；4 MB 上限；损坏 JSON 原文错误。

## 2. 实测（p210 76/76）
- Ctrl+C 闭包 6 对象（排除无关 pt）、文档/undo 不变；
- Ctrl+V 新 id、引用自包含、坐标一致、选中新根、一条 undo；
- Ctrl+X 删除一条 undo + 粘回新 id；
- 源层 ly-2 保留；跨文档粘贴（新建文档后）成功；无源层回退当前层；
- 输入框内 Ctrl+C/V 不触发；损坏 localStorage 零写入；
- 551 client tests；0 pageerror/0 非预期 error/0 原生 dialog。

## 3. 限制
- **跨层粘贴 undo 数**：服务端创建只进当前层；源层≠当前层时 `createBatch` + `assignLayer` = 2+ 条 undo（同层=1 条），提示写明；
- 粘贴 v1 不偏移（沿用原坐标，可再「移动」）；
- 不做系统剪贴板/跨浏览器/跨设备；
- 不支持的分组/视图等尚无。
