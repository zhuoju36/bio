# P73 验收：模型自动锁 + 解锁确认删结果

> 目标：把「模型锁定」做成传统结构设计软件语义——**求解成功自动锁定；解锁（有结果时）
> 先确认，确认后删除全部求解结果**。
>
> 分支：`feat-lock-results`（基线 `b5cbcb6`）
> 真机地址：`http://127.0.0.1:5174/?workspace=portal-frame`
> 截图：[p73-01-auto-locked.png](./p73-01-auto-locked.png)、
> [p73-02-unlock-confirm.png](./p73-02-unlock-confirm.png)、
> [p73-03-results-cleared.png](./p73-03-results-cleared.png)
> 逐步日志：[p73-verify-log.txt](./p73-verify-log.txt)

## 一、验收结论

Playwright Chromium（headless，1600×1000）按脚本逐条断言，全部 **PASS**：

| # | 验收项 | 结果 |
|---|---|---|
| 1 | 门式刚架求解成功 → 工具栏「解锁模型」+ 状态栏「模型已锁定」+ 提示「求解完成，模型已锁定（解锁将删除结果）」 | PASS（首屏视口 `/api/solve` 触发；F5 路径另在第 8 项复验） |
| 2 | 锁定时改属性被拦（回归）：提示「模型已锁定：解锁后才能应用属性修改…」 | PASS |
| 3 | 点解锁 → 非模态确认框，标题「解锁模型」、3 条已完成工况列名、写明不可撤销、按钮「取消 / 解锁并删除结果」 | PASS |
| 4 | 点「取消」→ 对话框关闭、仍锁定、`/api/struct/state` 的 `run.result.cases` 仍为 3 条 | PASS |
| 5 | 再点解锁 → 确认 → 状态栏「模型已解锁」、工具栏回「锁定模型」、提示「结果已清空，模型已解锁」 | PASS |
| 6 | 结果全部消失：右栏「尚未求解」、工况树 3 个徽标全「未运行」、快照 `run` 为 `undefined`、视口 `solution/modal/buckling/caseName=null`、`resultView='none'`、色标 `display:none` | PASS |
| 7 | 解锁后改模型不再提示「结果已失效」（没有结果可失效）；编辑不再被拦 | PASS |
| 8 | 再按 F5 求解 → 自动重新锁定，快照重新带回 3 条结果 | PASS |

已发生的无关噪音（基线既有，本任务未改 `bio-plugin-cad`）：提示条出现
「插件装配失败 bio-plugin-cad：插件已装载但构造失败（fiber 未进入 ACTIVE）」。

## 二、自动锁的触发点

- **工作台 store 的 `refresh()` 末尾**：`locked !== true && stale !== true &&
  hasResultEntries(run)` → `setLocked(true)`。凡是成功求解都会让快照里出现 `run`，
  所以分析页 / F5 / 视口 `/api/solve` / 工具表四条路都覆盖。
- 为什么不能只挂 `struct/result-changed`：宿主在求解成功后**先** `source.reload()`，
  SSE 事件随后才到（实测 F5 就是这样）；只认事件会漏掉"reload 先到"的时序。
- 逐阶段结果按设计**不发** `result-changed`（阶段结果是另一个缓存槽，载荷类型不同），
  由分析命令在成功后显式调用 `store.lockAfterSolve()` 补齐。
- 求解失败不会产生 `run`，因此不会锁；锁定状态**仍允许求解**。
- 幂等：已锁不重复提示；`setLocked` 同值不派发事件。

## 三、确认框

- 平台非模态 `api.openDialog`（`id = struct.model.unlock-confirm`，无遮罩）；
  不使用 `window.confirm`。
- 标题：「解锁模型」。
- 正文：`以下求解结果将被删除：`
  - `N 条已完成工况：名字…`（最多 5 条；超出追加「另有 M 条」）
  - 模态：「模态分析结果（N 阶）」；屈曲：「屈曲分析结果（N 个屈曲因子）」；
    时程：「时程结果 N 条：名字」
  - 警告：「解锁会删除当前全部求解结果，且不可撤销。」
- 按钮：`取消`（正文第一个可聚焦元素，Esc/✕ 同义）与主按钮 `解锁并删除结果`。
- 宿主没有 `openDialog` 时**拒绝删除**并保持锁定：没有显式确认就不删。

## 四、服务端端点契约

`POST /api/struct/results/clear`（只读语义之外**唯一**新增端点）

| 情形 | 状态码 | 响应 |
|---|---|---|
| 有结果 | 200 | `{ "ok": true, "cleared": N }`（N = 删除的已完成工况结果条数） |
| 没有结果 / 已清空 | 200 | `{ "ok": true, "cleared": 0 }`（幂等） |
| 未打开文档 | 400 | `{ "ok": false, "error": { code: "document-missing", message, field: "document" } }` |
| 求解进行中 / 其它服务错误 | 400 | `code: "clear-results-failed"`, `field: "result"`，message 原样透出 |
| 请求方法非 POST | 405 | `method-not-allowed` |
| profile 没装工作台 | 503 | `capability-missing` |

服务面 `StructAnalysisService.clearResults()`：

1. 取当前 `result()`；把 `statuses[name] === 'finished'` 的工况名交给
   `deleteCaseResults()`（依赖图级联只维护一份实现）；
2. 丢掉一次性结果 / 阶段结果两个缓存槽——模态、屈曲没有工况名，阶段结果是另一个槽，
   只删工况会留下"面板说尚未求解、快照里还有表"的半截状态；
3. 不碰文档、不进撤销栈、不发 `struct/document-changed`（结果不是文档内容，
   命令栈因此保留——这也是不能用"重开文档"清结果的原因）。

## 五、三层清理顺序

确认后严格按顺序，任何一步失败都不解锁：

1. **服务端**：`POST /api/struct/results/clear` 成功（失败 → 保持锁定 + 提示原因，
   结果与视图不动）；
2. **工作台客户端**：`source.reload()` 刷新快照 → 结果面板 / 工况树回「尚未求解」；
3. **视口客户端**：广播 `bio:struct-results-cleared` → 清
   `solution/modal/buckling/caseName/modeOrder`、`resultView='none'`、状态「尚未求解」、
   emit 重绘（结果层与色标由既有 `rebuildResults()` 的 `none` 分支清掉）；
   视口**不重拉 `/api/state`、不重新求解**（几何没变）；
4. 最后 `setLocked(false)` 并提示「结果已清空，模型已解锁」。

## 六、测试

实际跑出的数字（2026-11-25）：

| 命令 | 结果 |
|---|---|
| `pnpm test`（含 `tsc -b`） | 通过：全仓 src 2552 项、`packages/*/test` 259 项、工作台客户端 **675** 项（基线 659，+16）、demo **377** 项（基线 370，+7） |
| `node --test packages/bio-plugin-struct/client/*.test.js` | 通过：**461** 项（基线 457，+4） |
| `node --test packages/bio-plugin-struct-workbench/client/test/*.test.js` | 通过：**675** 项 |
| `pnpm run build` | 通过 |
| `pnpm run typecheck` | 通过（24 个 tsconfig + 措辞/测试配置检查） |
| `node scripts/i18n-coverage.mjs` | **60.8%**（≥ 60.7%；新增词条中英成对） |

覆盖的决策点：

- 工作台客户端：自动锁（成功锁 / 失败不锁 / 只 connect 不锁 / 已锁幂等 / 锁后仍可求解）、
  解锁四分支（无结果直接解锁、取消、确认成功、服务端失败）、缺确认框、缺清结果端点、
  确认框文案（5 条上限 + 另有 N 条 + 模态/屈曲/时程）与 Esc/关窗语义。
- 视口客户端：`bio:struct-results-cleared` 后 `solution/modal/buckling/caseName` 清空、
  `resultView='none'`、emit 一次、**零网络请求**；无结果时改模型不再提示「结果已失效」。
- 服务端：`clearResults()` 全量删除 + 幂等 + 模态无工况名也能清槽 + 过期结果清槽 +
  未打开文档报错；端点三种情形（有结果 / 无结果 / 未打开）与畸形计数。
- 桥接：`POST /api/struct/results/clear` 的方法/URL/错误透出。

## 七、边界与遗留

- 锁仍是**会话级**：刷新页面锁状态丢失；但服务端结果仍在，刷新后的首屏求解/快照
  会重新触发自动锁（等价于"有结果就受保护"）。是否把锁持久化到文档/工作区是另一个
  决策（真锁还需要服务端会话身份 + 鉴权，见 `docs/ui-mockups/real/p54-acceptance.md`）。
- `stale`（已过期）的结果不算"可用结果"：解锁时**不弹确认也不删**（快照里 `run`
  本就是 `undefined`）。若用户确需清理过期缓存，应在解锁前重新求解或由后续
  "清理过期结果"入口处理——本轮不静默删除用户看不见的数据。
- 服务端直接 `POST /api/struct/*` 的脚本仍绕得过客户端锁（v1 边界，同 P54）。
- 解锁只删**求解结果**，不动命令栈、文档、未保存标记。
