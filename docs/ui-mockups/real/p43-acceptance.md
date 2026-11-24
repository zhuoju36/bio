# UI 冗余清理（feat-ui-dedup）验收证据

> 截图是**真实浏览器**（Playwright + 本机 Chromium）打开 `examples/bio-demo-web`
> （端口 5299，本分支代码）后截的，不是手绘或拼贴。控制台错误见
> [`p43-console-errors-before.txt`](p43-console-errors-before.txt) /
> [`p43-console-errors-after.txt`](p43-console-errors-after.txt)（两次均为 **0**）。
> 同一次会话的 DOM 文本落在 [`p43-state-before.json`](p43-state-before.json) /
> [`p43-state-after.json`](p43-state-after.json)，原始日志是
> [`p43-verify-before.txt`](p43-verify-before.txt) /
> [`p43-verify-after.txt`](p43-verify-after.txt)，截图脚本是
> [`p43-acceptance.mjs`](p43-acceptance.mjs)。

## 复现

```bash
cd examples/bio-demo-web && PORT=5299 node server.ts   # 终端 A
# 终端 B：改前在 a8ff767 上跑，改后在 feat-ui-dedup 上跑
BIO_DEDUP_PHASE=before node docs/ui-mockups/real/p43-acceptance.mjs
BIO_DEDUP_PHASE=after  node docs/ui-mockups/real/p43-acceptance.mjs
```

`after` 阶段逐条断言七条验收；`before` 只记录（改前必然不满足，不然断言
会在改前失败，失去"改前"证据的意义）。空荷载数据由脚本 `POST
/api/struct/open` 打开一份清空三级荷载的文档得到。

## 逐条改前 → 改后

| # | 位置 | 改前（DOM 文本/DOM 列） | 改后 |
|---|---|---|---|
| ① | 状态栏 | `femrs 0.1.0 · 361 ms · 输入哈希 a54cc427` | `派生 default/v28 · 求解 135 ms · ⚠ 0 个提示` |
| ② | 底栏标签 | `构件表 结果表 荷载表 校验问题 0 消息 2` | `构件表 结果表 荷载表 校验问题 消息` |
| ③ | 右栏内容区 | 「分析」段首行 `荷载（样式 → 工况 → 组合）`；「结果」段首行 `结果` | 「分析」直接以 `2 个样式 · …` 开头；「结果」直接以 `求解器 femrs · …` 开头 |
| ④ | 构件表列 | 编号/类型/截面/材料/β/L/**N/V_y/V_z/T/M_y/M_z**/状态 | 编号/类型/截面/材料/β/L/状态；结果表仍有 `最大弯矩`、`支座反力` |
| ⑤ | 空荷载面板 | 三段：`① 荷载样式（0）… ② 荷载工况（0）… ③ 荷载组合（0）…` | 一句 `还没有荷载数据：先建一个荷载样式，再建工况和组合。` + 一个「+ 新建样式」 |
| ⑥ | AI 底栏 chips | `门式刚架 / m·kN / 派生 default/v28 / 当前 profile 没有可调用的工具` | `门式刚架 / m·kN / 没有可调用的工具` |
| ⑦ | 结果面板 | `1.07432 mm（分量下标 14）`；元信息 `dofs=6` | `1.07432 mm（结点 3 · uZ）`；元信息 `每结点 6 自由度`（`输入哈希` 保留） |

## 截图

| 改前 | 改后 |
|---|---|
| [`p43-before-overview.png`](p43-before-overview.png) | [`p43-after-overview.png`](p43-after-overview.png) |
| [`p43-before-results.png`](p43-before-results.png) | [`p43-after-results.png`](p43-after-results.png) |
| [`p43-before-analysis.png`](p43-before-analysis.png) | [`p43-after-analysis.png`](p43-after-analysis.png) |
| [`p43-before-tables.png`](p43-before-tables.png) | [`p43-after-tables.png`](p43-after-tables.png) |
| [`p43-before-results-table.png`](p43-before-results-table.png) | [`p43-after-results-table.png`](p43-after-results-table.png) |
| [`p43-before-loads-empty.png`](p43-before-loads-empty.png) | [`p43-after-loads-empty.png`](p43-after-loads-empty.png) |

## 未做（落在禁改文件里）

- ③ 中「属性」段：内容区第一行仍是 `h3 属性`，与段标题重复。该行在
  `packages/bio-plugin-struct-workbench/client/properties.js`（本任务禁改，
  另一代理正在改），按要求跳过，合并时一并删除即可。
- ④ 删除构件表六类内力列后，`N / V_y / V_z / T` 在结果表没有等价列
  （结果表只有「最大弯矩」）。聚合规则完整保留在
  `tables.js` 的 `summarizeMemberForces` / `summarizeMemberForcesAcrossCases`，
  若要在结果表补六类内力列，直接复用这两条规则即可。
