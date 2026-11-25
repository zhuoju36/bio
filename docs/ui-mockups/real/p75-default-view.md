# P75 验收：打开即原始模型、客户端不自动求解、树与 3D 画布并行加载

> 用户裁决：**打开工作区不自动求解**——"不用求解，要求解用户后续自己去分析面板
> 点击求解即可"。同时打开后默认只显示**原始模型**（不画变形/云图/色标），切到
> 需要结果的视图但没有结果时**不懒求解**，只提示去「分析」页点求解。
>
> 分支：`feat-default-view`（基线 `d594b85`）
> 真机地址：`http://127.0.0.1:5170/`（脚本自起，隔离数据目录 `/tmp/bio-p75-data`）
> 截图：[p75-01-open-raw.png](./p75-01-open-raw.png)、
> [p75-02-no-solve-network.png](./p75-02-no-solve-network.png)、
> [p75-03-need-solve-toast.png](./p75-03-need-solve-toast.png)、
> [p75-04-solved-locked.png](./p75-04-solved-locked.png)
> 逐步日志：[p75-verify-log.txt](./p75-verify-log.txt)
> 复跑：`node docs/ui-mockups/real/p75-verify.mjs`（Playwright Chromium，端口 5170）

## 一、验收结论

两个工作区（门式刚架 / 大跨度网架 9800 构件）各打开一次，32 项断言全部 **PASS**：

| # | 验收项 | 结果 |
|---|---|---|
| 1 | 打开后 network **没有任何 `POST /api/solve`** | PASS（门式刚架 0 次、网架 0 次） |
| 2 | `/api/state` 只发 **1 次**（宿主 open 与视口几何共用首屏预取） | PASS（旧行为：门式刚架 2 次、网架 3 次） |
| 3 | 默认结果视图 = 原始模型：HUD 只有「原始构架」、色标 `display:none`、「原始模型」按钮 `aria-pressed=true` | PASS |
| 4 | 打开后状态栏「尚未求解」、不做任何求解 | PASS |
| 5 | 切「变形」→ 只出现「暂无结果：请先在「分析」页点求解」toast，network 零相关请求、零 `/api/solve` | PASS |
| 6 | 切回「原始模型」→ 零请求 | PASS |
| 7 | 去「分析」页点「求解」→ **恰好 1 次** `/api/solve` | PASS（门式刚架） |
| 8 | 求解成功后自动锁定（状态栏「模型已锁定 · 编辑已停用」），变形可看（HUD 含变形、色标可见） | PASS |
| 9 | 再切其它结果视图不重复求解 | PASS（`/api/solve` 仍为 1） |
| 10 | 控制台 0 错误（两个工作区、全流程） | PASS |

复跑日志：`结论：PASS（32/32）`。

## 二、自动求解调用点清单（改后客户端为零）

改前客户端唯一的自动求解调用点是 `packages/bio-plugin-struct/client/store.js` 的
`openWorkspace()` 末尾 `await this.solve()`。改后：

| 位置 | 作用 | 是否自动 |
|---|---|---|
| `packages/bio-plugin-struct/client/store.js` | **已删除 `solve()` 方法**；`openWorkspace` 只读 `/api/state` + `/api/struct/state` | **无** |
| `examples/bio-demo-web/public/app.js` 的 `runWorkbenchSolve()` | 分析页「求解」/ F5 的宿主桥接 | 手动（用户点命令） |
| `examples/bio-demo-web/server.ts` 的 `POST /api/solve` | 服务端端点 | 只被上一条调用 |
| 求解器包 `*.solve()` / 测试替身 | 内核 / 单元测试 | 不经过浏览器 |

验证命令与输出（改后）：

```text
$ grep -rn "fetch('/api/solve'" packages examples --include=*.js --include=*.ts | grep -v node_modules
examples/bio-demo-web/public/app.js:144:    response = await fetch('/api/solve', {   # runWorkbenchSolve，手动命令

$ grep -n "store.solve" packages/bio-plugin-struct/client/store.js
（无输出：方法已删除）
```

`/api/solve` 在 store.js 里只剩注释（说明字段形状），没有 fetch 调用。
门式刚架真机上手动点「求解」后 `/api/solve` 恰好 1 次（日志第 18 行）。

## 三、默认原始模型

- `store.resultView` 默认 `'none'`（基线是 `'deformation'`）。
- 视口 `rebuildResults()` 的 `none` 分支本来就会清空结果组与色标；HUD 只写
  「原始构架」，不写变形说明；色标 `display:none`。
- 关闭加载后的状态是 `尚未求解`（不是停在「正在加载模型…」）。
- 结果页「原始模型」按钮勾选（`aria-pressed=true`），「变形」未勾选。

## 四、切结果视图：不求解，只提示

`store.setResultView(view)` 现在是纯视图状态：

1. 切到需要结果的视图（变形 / 内力 / 应力 / 振型）且**当前没有可用结果**时，
   不发任何请求；沿注入的提示通道弹一次画布顶部小 toast：
   `暂无结果：请先在「分析」页点求解`（`struct.result.need-solve`，中英双语）。
2. 「可用结果」的判据：`none` 永远可用；`mode` 看 `modal` 阶次数；其余要求
   `solution !== null` 且有当前工况（视口真能画出来才算有）。
3. 有结果时照常切换，不重新求解；切回「原始模型」不提示、不请求。
4. 功能区结果命令 / 振型命令在没有结果时**不再报告**「结果视图：X」，避免用
   同一 toast 把求解指路盖掉（有专门单测钉住）。

提示通道由 `index.js` 注入（`installResultNotice(toastResult)`）：有视口走
`toast.js` 的 1200ms 短回声，没有视口退回 `api.notify`。store 本身不 import
DOM / three。

## 五、树与 3D 画布并行加载

改动（`examples/bio-demo-web/public/app.js` + `struct-workspace-open.js` + store）：

1. **宿主 open 与插件装载并行**：首屏不再 `await opener.open()` 之后才
   `loadClientPlugins`；两者同一拍开始。
2. **首屏几何预取、宿主与视口共用**：app.js 在启动 open 的同时发一次
   `/api/state?workspace=<初始>`；`createWorkspaceOpener` 的 `prefetchedState`
   与插件的 `api.structInitialGeometry` 拿到的是**同一个 promise**。
   因此整页只有 1 次 `/api/state` 请求、服务端只构建一次；预取失败/形状不可
   消费时两边各自回落到正常请求（错误口径不变）。
3. **重复打开抑制**：`openWorkspace` 按"同一工作区已打开"/"同一工作区正在打开"
   去重；`?workspace=` 非列表首项时，插件的 `selectWorkspace` 会触发
   `onWorkspaceChange`，宿主复用首屏那次 open，不再发第二个
   `/api/struct/open`。旧代码在这个路径上会重复 open + 重复求解。
4. **文档快照收敛**：文档交给工作台后，`onWorkbenchOpened`（在 `source.reload`
   之前）派发 `bio:struct-workbench-opened`，视口重读**只读**快照；与树的重读
   落在服务端 25ms 在飞去重窗口内，不额外构建。
5. **几何代次**：`geometryToken` 丢弃切工作区后回来的旧 `/api/state` 响应，
   旧几何不会覆盖新画布。

### 时序（真机，从 `page.goto` 起算）

最终验收（loadavg 28/25/24，机器上有其它任务）：

| 工作区 | 树就绪 | 画布可见 | 首次交互（滚轮→rAF×2） | `/api/state` | `/api/solve` |
|---|---|---|---|---|---|
| 门式刚架 | 2,370 ms | 8,217 ms | 10,290 ms | 1 | 0 |
| 大跨度网架 9800 | 10,469 ms | 17,204 ms | 20,517 ms | 1 | 0 |

并行前后对照（同机 loadavg ≈22；旧行为用 `git show d594b85:` 临时换回四个文件，
`/api/solve` 用 Playwright 拦掉以免等待求解，各跑 2 趟）：

| 工作区 | 版本 | 树就绪 | 画布可见 | `/api/state` | `/api/solve` |
|---|---|---|---|---|---|
| 门式刚架 | 旧 | 3,137 / 3,461 ms | 8,301 / 7,673 ms | 2 | 1 |
| 门式刚架 | 新 | 4,064 / 3,536 ms | 9,301 / 7,715 ms | **1** | **0** |
| 大跨度网架 | 旧 | 12,951 / 9,410 ms | 20,060 / 16,805 ms | 3 | 2（重复 open） |
| 大跨度网架 | 新 | 9,708 / 8,147 ms | 15,639 / 14,282 ms | **1** | **0** |

结论：网架的树与画布都快了约 2–3 s，`/api/state` 由 3 次降为 1 次，重复的
open/solve 消失；门式刚架两种口径相当（小模型本来只有 ~100ms 的构建）。旧行为
真正的"尾巴"是自动求解：网架 63–109 s（p69 实测），现在完全不存在。

**遗留（如实记录）**：树仍比画布早约 1–8 s。原因不是 open 路径，而是客户端插件
装载顺序——工作台插件排在结构视口之前，模型树要等它 apply 完。尝试过把插件拆成
两条并发链：树就绪反而从 9.4–13.0 s 推迟到 15.2–18.3 s，画布只快 0–1 s，因此
**回退为顺序装载**，只保留"宿主 open ↔ 插件装载"这一层并行（见 app.js 注释）。
状态栏在这种顺序下显示「尚未求解」，不会空着。

## 六、验证

| 命令 | 结果 |
|---|---|
| `pnpm run build` | 通过 |
| `pnpm test` | src 2562 / packages 259 / workbench 675 / demo 378 全通过 |
| `node --test packages/bio-plugin-struct/client/*.test.js` | **502**（基线 491，+11） |
| `node --test packages/bio-plugin-struct-workbench/client/test/*.test.js` | 675（不变） |
| `pnpm run typecheck` | 通过 |
| `node scripts/i18n-coverage.mjs` | 61.2%（≥61.1%） |

新增测试：

- `packages/bio-plugin-struct/client/store-open.test.js`（9 条）：打开不 fetch
  `/api/solve`、默认 `none`、预取复用/回落、重复打开抑制、旧几何不覆盖、
  无结果切视图只提示、有结果切视图不请求、振型数据判据、非法视图白名单。
- `examples/bio-demo-web/src/first-screen-parallel.test.ts`（1 条）：几何在宿主
  open 完成前已可画、整页 1 次 `/api/state`、0 次 `/api/solve`、默认
  `resultView=none`、`onWorkbenchOpened` 后视口拿到同一份文档。
- 命令层 +2 条：无结果时不报告「结果视图：X」/「暂无模态数据」，不盖掉求解指路。
- 既有 `document-replaced-event.test.ts` 改为断言「重拉几何、不自动求解」。

## 七、边界 / 没做的事

- 不改求解器、派生、schema、锁定语义；不改模型 `open()` 的"换文档"语义。
- 不改结果页按钮集合，不删分析页「求解」；手动求解成功后自动锁定仍由既有
  `bio:struct-lock-changed` 镜像负责。
- 首屏预取只服务**第一次**装载，插件 apply 完成后清空；切换工作区仍由插件
  自己读几何。
- 后台 `GET /api/ai/status` 等轮询不计入本验收的网络统计（只看
  `/api/state`、`/api/struct/state`、`/api/struct/open`、`/api/solve`）。
