# P91 求解状态：功能区单一胶囊

> 按 CTO 收窄：只保留**一个常驻状态指示**（功能区「分析」→「求解状态」胶囊）。
> 不做底栏重复胶囊、不做结果面板顶部 banner、不做求解成功/失败 toast；
> 求解日志 / SSE 进度 / 模态对话框留给下一步任务。

## 状态机

`packages/bio-plugin-struct-workbench/client/store.js` 的 `analysisStatus`：

| 字段 | 含义 |
|---|---|
| `phase` | `idle` / `solving` / `done` / `failed` / `stale` |
| `startedAt` / `elapsedMs` | 本次请求开始时刻 / 成功耗时 |
| `totalCases` / `completedCases` | 工况总数 / 完成数（P0 拿不到逐工况进度时只报总数） |
| `warnings` / `errors` | 文档校验问题计数（`issuesKnown` 区分“0 条”与“读不到”） |
| `message` | 失败原文（服务端消息，不改写）或过期原因 |
| `updatedAt` | 最近一次迁移时刻 |

迁移：

- 求解开始 → `solving`（清上一条错误）；
- 成功 → `done`（有 warning 仍是 done，警告计数单独展示）；
- 失败 → `failed`（原文保留）；
- `struct/document-changed` 且**编辑前已有结果** → `stale`；
- 换文档 / 切工作区 → `idle`；
- 同一状态重复写入不重复通知。

## 胶囊五态

| 状态 | tone | 标题 | 点击 |
|---|---|---|---|
| 求解中 | `info` 蓝 | `求解中…`（带不确定进度，不伪造百分比） | 禁用 |
| 完成 | `ok` 绿 | `✓ 求解完成 · 247 ms` | 打开结果面板 |
| 有警告 | `warn` 琥珀 | `⚠ 1 条警告 · 59 ms` | 打开底栏「校验问题」 |
| 失败 | `error` 红 | `✕ 求解失败` | 打开结果面板并定位服务端原文 |
| 过期 | `muted` 灰 | `结果已过期` | 提示按 F5 / 点「求解」重算 |

颜色由 bio-ui 的既有深色主题变量（`--bio-ok` / `--bio-warn` / `--bio-error` /
`--bio-accent` / `--bio-muted`）给出；按钮通过新增的可选 `tone` 字段在
`refresh()` 时重新求值，只加 3px 左侧色条与状态色，不改布局。

## 可访问性

- 胶囊标题（button text）随状态变化；求解中禁用并保留 disabledReason；
- 失败 tone 为 error，状态机 `describeAnalysisStatus().ariaLive = 'assertive'`；
  求解中/完成为 `polite`；
- 图标符号（✓ / ⚠ / ✕ / … / ◷）与文字同源，读屏读得到同一状态。

## 真机验收

脚本：`node docs/ui-mockups/real/p91-acceptance.mjs`（自起 5152，隔离数据
`/tmp/p91-data`、工作区 `/tmp/p91-workspace`，不碰 5153–5186）。

| 截图 | 验证 |
|---|---|
| `p91-01-solving.png` | 求解中：蓝胶囊 + 「求解中…」 |
| `p91-02-done.png` | 完成：绿胶囊 + `✓ 求解完成 · 247 ms`；点击打开结果 |
| `p91-03-failed.png` | 拦截 `/api/solve` 422：红胶囊；toast 消失后仍在；点击打开结果并显示原文 |
| `p91-04-warning.png` | 注入 1 条 warning：琥珀胶囊；点击切底栏「校验问题」 |
| `p91-05-stale.png` | 真实编辑构件 β：灰胶囊「结果已过期」，不显示旧耗时 |

日志：`p91-verify-log.txt`（20/20 checks，控制台 0 error，预期 503 除外）。

## 遗留（P1）

> P93 已补上求解过程模态 + 实时日志（见 `p93-solve-modal.md`）；SSE 仍只发结果事件，
> 逐工况进度/百分比没有伪造——内核一次调用解整批，日志只报真实的开始/结束状态。

- ~~求解过程模态对话框 + 实时日志~~（P93 已实现，日志走 `POST /api/solve/stream`）；
- SSE 进度 / 逐工况完成数（当前只报“共 N 个工况”，不伪造百分比）；
- 多工况逐条状态（P93 的日志已逐工况报完成/未运行/失败，胶囊本身仍只报汇总）。
