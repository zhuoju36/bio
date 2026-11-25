# 模型树「截面 / 材料」只读组与点击过滤（P51 / feat-tree-definitions）

> 这些截图是**真实浏览器**（Playwright + 本机 Playwright 缓存里的 Chromium）打开
> `examples/bio-demo-web`（端口 5511，本 worktree `feat-tree-definitions` 代码）后逐条
> 操作截下来的，不是手绘或拼贴。控制台错误见
> [`p51-console-errors.txt`](p51-console-errors.txt)（本次为 **0**）。同一次会话读到的
> 关键数据与实测值落盘在 [`p51-verify-log.txt`](p51-verify-log.txt)，脚本是
> [`p51-acceptance.mjs`](p51-acceptance.mjs)。

## 这次做了什么

按裁决在左栏补两个**只读定义组**（默认展开，紧随「构件 / 板·墙」——定义是构件的
属性，放在支座/约束等独立实体之前读起来连续）：

| 组 | 条目 | 副标题 | 空态 |
|---|---|---|---|
| 截面 | `sectionLabel`（矩形给 `400×400`，其余给名称） | `被 N 根引用` / `未被引用` | `还没有定义截面 · 在「定义 → 截面…」里新建` |
| 材料 | `materialLabel`（名称） | 同上 | `还没有定义材料 · 在「定义 → 材料…」里新建` |

- 组徽标 = **定义数量**（与其它组一致），不是被引用数。
- 行只读：可点击选中，但没有编辑/删除动作；编辑仍在功能区「定义」。
- `title`：`400×400 · 被 2 根引用：柱 #1 · C1、柱 #4 · C2`（最多 5 个构件，
  超出写 `等 N 根`；构件标签复用 `memberLabel`）。
- 引用计数来自 `GET /api/struct/definitions` 的 `usage`（服务端唯一口径）。
  usage 未到达时先画「未被引用」，到达后 store `emit` 重画，**组不消失**。

## 点击行为（实测）

门式刚架：4 根构件、2 个截面（`400×400` 柱 ×2、`300×600` 梁 ×2）、1 个材料 `C30`（4 根）。

| 操作 | 实测 |
|---|---|
| 点截面 `400×400` | `selectionSet.members = [1, 4]`；底栏只剩 `#1 / #4` 两行，出现 `过滤中：截面 400×400（2 根） · 清除`；底栏说明 `已选 2 根构件` |
| 反向选择事件 | `bio:struct-select-request` detail = `{ kind:'member', id:4, members:[1,4] }`（`members` 个数 = usage 计数 2） |
| 点「清除」 | 过滤条消失、构件表恢复 4 行；**选择保留**（仍 `已选 2 根构件`） |
| 点 0 引用定义（新建 `P51 未引用 200×400`） | toast「该截面没有被任何构件引用」；不设置过滤；**选择保留**（仍 `已选 2 根构件`） |
| 切英文 | 组名 `Sections / Materials`、副标题 `Referenced by 2 members` / `Not referenced`、过滤条 `Filtering: Section 400×400 (2 members) · Clear`；定义名 `C30` 与尺寸 `400×400 / 300×600` 不变（只翻译文字，不翻译数字与符号） |

## 关于「画布高亮 N 根」

本分支基线 `2850c68` 的视口（`packages/bio-plugin-struct/client`）只有单向广播
`bio:struct-selection-changed`，**没有反向选择通道**；因此本分支派发的
`bio:struct-select-request` 在当前 worktree 里没有接收方，画布像素层不会高亮。
这是跨包契约，不在本任务可改范围：

- 工作台派发 `bio:struct-select-request`，detail =
  `{ kind:'member', id: 主选中, members: number[] }`；
- 并行分支 `fix-delete-gaps` 在视口 `applySelectRequest` 里补 `members` 分支
  （`selectMany({members, nodes: []}, {mode:'replace'})`）；
- 合并顺序：先 `fix-delete-gaps`，再本分支；画布高亮 N 根由架构负责人在集成分支复验。

本脚本因此断言事件 detail 的 `members` = 使用该截面的全部构件 id（与 usage 计数一致），
而不是像素颜色。

## 截图

| 文件 | 内容 |
|---|---|
| `p51-01-tree-definitions.png` | 门式刚架：树里「截面 (2)」「材料 (1)」与 `400×400 被 2 根引用` |
| `p51-02-filtered-members.png` | 点截面后的构件表过滤条 + 只剩 2 行 |
| `p51-03-cleared.png` | 点「清除」后恢复 4 行 |
| `p51-04-zero-ref.png` | 点 0 引用定义：toast + 选择/过滤不变 |
| `p51-05-english.png` | 英文：组名/副标题英文，定义名与尺寸不变 |

## 结论

脚本 `p51-acceptance.mjs` 本次跑 **35 条断言全过、控制台 0 错误**。
