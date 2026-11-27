# p50 验收：统一删除入口（构件 / 板墙 / 支座 / 连接 / 孤立节点）

脚本：[`p50-acceptance.mjs`](p50-acceptance.mjs)；日志 [`p50-verify-log.txt`](p50-verify-log.txt)；
控制台 [`p50-console-errors.txt`](p50-console-errors.txt)（0 错误）。

```bash
# 本 worktree、5499 起演示服务
PORT=5499 BIO_DATA_DIR=/tmp/bio-p50 \
FEMRS_MODULE=/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js \
  node examples/bio-demo-web/server.ts

node docs/ui-mockups/real/p50-acceptance.mjs
```

## 验收用的模型

演示的 `plate` 工作区里 16 块板**全部被面荷载引用**，服务端按既有规则拒绝
删除（`removeMember` 的引用守卫，提示"请先删除这些支座，或把荷载改到别的
构件"）。为了验证「可删路径 + Ctrl+Z」而不绕开守卫，脚本通过
`POST /api/struct/document/open` 打开一份无荷载的专用文档 `p50-delete-model`：
1 根梁 + 2 根柱 + 1 块板 + 1 面墙 + 2 个支座（锚在柱上）+ 1 条连接 +
2 个孤立节点。全部操作走真实 UI。

## 逐项结果

| # | 验收项 | 结果 | 证据 |
|---|---|---|---|
| 1 | 树里点「梁 #1」→ 画布右键「删除构件」→ 构件 −1；Ctrl+Z 恢复 | ✅ 5→4→5 | `p50-01-tree-select-member.png`、`p50-02-member-deleted.png` |
| 2 | 选中板 → 右键「删除板/墙」→ 删除成功；Ctrl+Z 恢复 | ✅ 5→4→5 | `p50-03-slab-menu.png` |
| 2a | 删除板后连接端点失去唯一宿主 → 连通性告警（不阻止删除） | ✅ | `p50-03b-slab-dangling-warning.png` |
| 2b | 选中墙 → 同一个「删除板/墙」动作；Ctrl+Z 恢复 | ✅ 5→4→5 | 日志 |
| 3 | 支座组行「删除」→ 支座 2→1；右键「释放约束」同端点也能删；Ctrl+Z 恢复 | ✅ | `p50-04-support-row-delete.png` |
| 3b | 选中支座时右键菜单只有「释放约束…」（不再出现「删除构件」） | ✅ | 日志 |
| 3c | 该端点没有支座时提示「该端点没有支座可释放」 | ✅ | 日志 |
| 4 | 孤立节点行「删除」→ 2→1；Ctrl+Z 恢复 | ✅ | `p50-05-isolated-node-delete.png` |
| 5 | 选中构件按 Delete → 删除；Ctrl+Z 恢复 | ✅ 5→4→5 | 日志 |
| 5a | Backspace 与 Delete 同义 | ✅ 5→4→5 | 日志 |
| 5b | 无选中按 Delete 只提示、不改文档 | ✅ | 日志 |
| 6 | 选中板时菜单**没有**「删除构件」；选中构件时**没有**「删除板/墙」 | ✅ | 日志内菜单文本 |
| 7 | 控制台 0 错误；截图 `p50-*.png` | ✅ | `p50-console-errors.txt` 为空 |
| 8 | 连接行「删除」→ 连接 1→0；Ctrl+Z 恢复 | ✅ | 日志 |

## 已知边界（不是本次 UI 能绕开的）

1. **被荷载/支座引用的构件（含板墙）仍由服务端拒绝删除**，界面显示服务端
   原文（例如"仍被 1 处引用：荷载样式 面荷载样式（id 40）的面荷载"）。演示
   `plate` 工作区的所有板都属于这种情况。要支持"连荷载一起删"需要服务端在
   同一条编辑里级联（一次撤销点），属于端点语义变更，本次未自行添加。
2. 支座只锚在**构件端点**（`SupportTarget` 只有 `member-end`），所以「释放
   约束」按"被选中构件端点上的支座"释放；选中多条构件时会释放这些构件全部
   端点上的支座，并在提示里给数量。
3. 派生结点（构件/板合并出来的结点）不是文档实体，不能单独删除；菜单给的是
   说明项，不是"删除节点"。
