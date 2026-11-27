# 多条时程工况验收证据（P47）

> 这些截图是**真实浏览器**（Playwright + 本机 Chromium）打开
> `examples/bio-demo-web`（端口 5399，本分支代码）后逐条操作截下来的，
> 不是手绘或拼贴。同一次会话读到的关键数据在
> [`p47-verify-log.txt`](p47-verify-log.txt)，控制台错误在
> [`p47-console-errors.txt`](p47-console-errors.txt)（本次为 **0**），
> 截图脚本是 [`p47-acceptance.mjs`](p47-acceptance.mjs)。

## 这次修的是什么

旧契约里，一次求解的时程结果被写成快照顶层的**单字段** `timeHistory`：

- `findTimeHistory()` 只返回 `result.cases` 里**第一条** `kind === 'time-history'`；
- 于是建两条时程工况时，第二条的结果在 `/api/solve` 与
  `/api/struct/state` 里根本不存在；
- 功能区「工况 / 组合」下拉只读 `run.result.cases`（时程结果不在里面），
  两条时程工况都不可选；
- 右栏结果面板只认 `result.timeHistory`，与"当前选中工况"无关。

现在：

| 层 | 契约 |
|---|---|
| 序列化（`/api/solve`、`/api/struct/state`） | `timeHistories?: Record<工况名, SerializedTimeHistory>`；无时程结果时**键整个消失**（不写空对象）；写侧不再输出单条 `timeHistory` |
| 旧快照读取 | 客户端在 `timeHistories` 缺失时回退读单条 `timeHistory`（按它自己的 `caseName` 补成单键表） |
| 下拉选项 | `result.cases` 的静态工况/组合 **＋** 文档 `loadCases` 里 `type === 'time-history'` 且 `statuses[name] === 'finished'` 的工况；标签沿用「`TH-1 · 工况`」后缀 |
| 面板选择 | 选中的是时程工况 → 显示 `timeHistories[名字]`；选中静态工况/组合 → 静力布局、时程区消失；没有选中值时恰好一条时程结果才直接显示，多条则提示去下拉选（不随便挑一条） |
| 面板状态 | 峰值表选中行按工况名隔离（`ui.selectedDofByCase[工况名]`），切到另一条不沿用上一条的选中行 |

## 操作产生的文档 / 结果状态

演示工作区「门式刚架」（4 构件 / 5 结点 / 2 固定支座）里：

| 实体 | 类型 | 说明 |
|---|---|---|
| `恒载` / `风载` | `linear-static` | 夹具原有 |
| `地震时程` | `time-history`（linear + direct，dt=0.01，steps=100，荷载 `#2 i 端 UZ = 1000 N` 常数） | 本次新建（A） |
| `TH-1` | `time-history`（同上，荷载 `#2 i 端 UZ = 2000 N` 常数） | 本次新建（B） |

两条时程工况**同一构件端点、同一波形，只有幅值差 2 倍**——线性响应下
峰值必须恰好差 2 倍；任何"把 B 显示成 A / 只序列化一条 / 反复用同一条"
的错误都会在数值上暴露。

求解后 `/api/struct/state` 的原始峰值（逐自由度峰值数组的最大绝对值）：

| 工况 | 峰值最大绝对值（m） | 说明 |
|---|---|---|
| `地震时程`（1000 N） | `1.657443617954484e-6` | A |
| `TH-1`（2000 N） | `3.314887235908968e-6` | B = 2 × A |

## 五条验收的对应证据

| # | 验收项 | 截图 / 证据 |
|---|---|---|
| 1 | 建两条时程工况（不同幅值，同一构件端点）→ 求解 → 工况下拉出现两条 | [`p47-01-two-cases-dropdown.png`](p47-01-two-cases-dropdown.png)：下拉选项 = `恒载 / 风载 / 地震时程 · 工况 / TH-1 · 工况`。快照里 `timeHistories` 键 = `TH-1 / 地震时程`（见 `p47-verify-log.txt` ②）。 |
| 2 | 选 A → 峰值表峰值 = A 的量级；选 B → 峰值 ≈ 2 × A | [`p47-02-case-a-peaks.png`](p47-02-case-a-peaks.png)：标题「时程结果（工况「地震时程」）」、选中行 `#8 结点 2 · uZ = 0.00165744 mm`；[`p47-03-case-b-peaks.png`](p47-03-case-b-peaks.png)：标题切到「TH-1」、选中行 `#8 = 0.00331489 mm`（≈ 2 倍）。曲线分别见 [`p47-02b-case-a-curve.png`](p47-02b-case-a-curve.png) / [`p47-03b-case-b-curve.png`](p47-03b-case-b-curve.png)（纵轴上限 0.00179004 ↔ 0.00358008 mm，也是 2 倍）。 |
| 3 | 切到静态工况 → 时程区不再显示 | [`p47-04-static-hides-time-history.png`](p47-04-static-hides-time-history.png)：下拉显示 `恒载`，右栏只有「工况「恒载」/「工况「风载」」的静力摘要，DOM 里 `.bio-result-analysis.kind-time-history` 数量为 0（脚本断言 `panelStatic === null`）。 |
| 4 | 刷新页面 → 结果仍按工况名读出（不需要点求解） | [`p47-05-after-refresh.png`](p47-05-after-refresh.png)：刷新后下拉选 `TH-1`，标题与峰值（`0.00331489 mm`）与刷新前一致；脚本复核面板峰值 = 快照 `timeHistories['TH-1'].peak.displacements` 的最大绝对值（`3.314887235908968e-6 m`）。刷新后**没有点过「求解」**。 |
| 5 | 控制台 0 错误 | [`p47-console-errors.txt`](p47-console-errors.txt)：`[]`。 |

### 关于"刷新不需要重新求解"的一个事实

演示宿主在刷新时会重新 `open` 工作区（`examples/bio-demo-web/public/struct-workspace-open.js`
的 `last` 只在内存里），这会清掉工作台的 `run`；随后结构视口插件既有的启动链
（`packages/bio-plugin-struct/client/store.js` 的 `openWorkspace() → solve()`）
会自动再求解一次。也就是说：**刷新后浏览器确实会自动重算一次**，但
（a）用户不需要点「求解」；（b）右栏结果面板始终只读 `/api/struct/state`
快照，按 `timeHistories[工况名]` 取数——上表第 4 条的两处数值复核的就是这条路径。

刷新后"完全不重算"要改客户端的启动链（`bio-plugin-struct/client/**`，本任务
禁改），或让工作台 `open()` 在文档未变时保留结果（`bio-plugin-struct-workbench/src/**`，
不在本任务所有权内）。这里如实记录，不假装做到了。

## 复现

> 脚本从**干净的演示进程**开始（文档里不应已有名为「地震时程」/「TH-1」的
> 工况，否则第二次保存会因重名被服务端拒绝）。重跑前重启服务进程。

```bash
# 1) 本分支代码起演示（5399）
cd /home/zhuoju36/software-automation/bio-wt/th2
FEMRS_MODULE=/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js \
  PORT=5399 node examples/bio-demo-web/server.ts

# 2) 另一个终端
BIO_DEMO_URL=http://127.0.0.1:5399/ node docs/ui-mockups/real/p47-acceptance.mjs
```

Playwright 启动参数（环境里没有系统 Chrome，用缓存里的 Chromium）：

```js
chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
```

截图时把右栏宽度临时调到 640px（`.bio-shell` 的 `--bio-right-width`）、并把
目标区域滚进右栏的可视区；这些只是截图设置，不改变产品布局与行为。
