# 连接（Link）界面验收证据（feat-link-ui）

> 这些截图是**真实浏览器**（Playwright + 本机 Chromium）打开
> `examples/bio-demo-web`（端口 5299，本分支代码）后逐条操作截下来的，
> 不是手绘或拼贴。控制台错误见 [`p39-console-errors.txt`](p39-console-errors.txt)
> （本次为 **0**）。同一次会话读到的关键数据落盘在
> [`p39-verify-log.txt`](p39-verify-log.txt)，截图脚本是
> [`p39-acceptance.mjs`](p39-acceptance.mjs)。
>
> 环境里没有系统 Chrome，用的是 `/home/zhuoju36/.cache/ms-playwright/` 下的
> Chromium（脚本用 `executablePath` 显式指定）。复现见文末。

## 操作产生的文档状态

演示工作区「门式刚架」原为 4 构件 / 5 节点 / 2 固定支座。本次验收在同一会话里：

| 实体 | 说明 |
|---|---|
| `Link #12`「端部弹簧」 | 节点 #1 (0,0,0) ↔ 节点 #5 (6,0,0)，UZ=1e6 N/m；第 ④ 条改成 2e6 |
| `Link #13` | 节点 #1 (0,0,0) ↔ 网格点 (3,1,0)，UZ=1e6 N/m；**端点 j 悬空**（第 ③ 条） |

`Link #12` 的两端都落在柱脚的构件端点上（且有固定支座），**没有**悬空警告；
`Link #13` 的自由端只被这条 Link 引用，派生会给
`link-dangling-endpoint`。

## 七条验收的对应证据

| # | 验收项 | 截图 / 证据 |
|---|---|---|
| 1 | 点「连接」→ HUD 提示 → 两次点击 → 刚度对话框（端点坐标正确） | [`p39-01-link-dialog.png`](p39-01-link-dialog.png)：功能区「节点与支座」组里「连接」按钮处于 `✓ 连接`；HUD 原文 = `点取连接端点 1（Esc / 右键取消）` + `吸附：节点 > 构件端点 > 网格`；两次点击后对话框标题 `连接 #新建`，`端点 1：节点 #1 (0.000, 0.000, 0.000)`、`端点 2：节点 #5 (6.000, 0.000, 0.000)`。 |
| 2 | 填 UZ=1e6 → 确定 → 树出现 Link、属性面板显示刚度 | [`p39-02-link-created.png`](p39-02-link-created.png)：提示条 `已创建连接 #12（已退出绘制态）`；左栏「约束」组计数 1，条目 `连接 #12 · 端部弹簧`，副标题 `k3=1e6 N/m · (0, 0, 0) ↔ (6, 0, 0)`，右侧「删除」；右栏属性面板显示编号/名称/两端坐标/6 个刚度（0 写成「不连接」）。 |
| 3 | 悬空端点 → 提示条/属性面板出现 `link-dangling-endpoint` 原文 | [`p39-03-dangling-warning.png`](p39-03-dangling-warning.png)：提示条（错误态）与属性面板警示行都以 `link-dangling-endpoint` 开头，后接原文：`连接 #13 的端点 j (3.000, 1.000, 0.000) 只被这条连接引用，没有其它构件或支座提供刚度——求解会因 MATRIX_SINGULAR 失败。…`。 |
| 4 | 树上点该 Link → 预填 → 改 UZ=2e6 → 保存 → 属性面板更新 | [`p39-04-link-edited.png`](p39-04-link-edited.png)：树上点击 `连接 #12` 后对话框标题 `连接 #12`、UZ 预填 `1000000`；改成 `2000000` 保存后属性面板 `平动 UZ = 2e6 N/m`。 |
| 5 | 删除 → 树条目消失 → Ctrl+Z 恢复 | [`p39-05a-link-deleted.png`](p39-05a-link-deleted.png)：确认框 `确定删除连接 #12？删除后可用 Ctrl+Z 撤销。` 后「约束」组回到空态；[`p39-05b-link-restored.png`](p39-05b-link-restored.png)：Ctrl+Z 后 `连接 #12 · 端部弹簧` 回到树里（刚度仍为 2e6，与撤销点一致）。 |
| 6 | 切英文 → 命令标题与对话框按钮/字段变英文（单位符号不变） | [`p39-06-en-dialog.png`](p39-06-en-dialog.png)：选项卡 `Model`、命令按钮 `Link`、HUD `Pick link endpoint 1 (Esc / right-click to cancel)` / `Snap: joint > member end > grid`；对话框 `Link #new` / `Endpoint 1: Joint #1 (0.000, 0.000, 0.000)` / `Name (optional)` / `Translation stiffness` / `Rotation stiffness` / `Cancel` / `OK`；单位仍是 `N/m`、`N·m/rad`，自由度仍是 `UX…RZ`。左栏面板也随语言重画（`Link #12`）。 |
| 7 | 控制台 0 错误 | [`p39-console-errors.txt`](p39-console-errors.txt)：`[]`。 |

## 过程说明（两件需要如实说的事）

1. **第 ③ 条排在 ④/⑤ 之后执行**：第 ⑤ 条的 Ctrl+Z 会触发视口
   `bio:document-replaced` → 重开工作区并求解。若此时文档里已有第 ③ 条的
   悬空 Link，求解会按预期失败（MATRIX_SINGULAR），控制台会因此出现一条
   **真实**错误——与第 ⑦ 条“0 错误”冲突。为了在同一会话内同时钉住
   “撤销恢复”和“悬空警告”，脚本先做 ①→②→④→⑤（此时文档可解），再做 ③
   与 ⑥。截图编号保留验收项编号，执行顺序见 `p39-verify-log.txt`。

2. **悬空端点判定在客户端重算**：`link-dangling-endpoint` 是**派生期**
   warning，而 `POST /api/struct/links` 的成功响应只带文档校验问题
   （`documentIssuesAfter` 不派生），`/api/struct/state` 也只暴露派生指纹与
   构件→单元映射。当前客户端拿不到派生 warning 列表，示例宿主的端点又不在
   本任务所有权内（禁改 `examples/**`），所以 `client/link.js` 与
   `client/link-model.js` 按 `packages/bio-struct-model/src/derive.ts` 的同一
   判定重算一遍：端点只被该 Link 引用、没有非 Link 单元、也没有支座。
   已知边界（代码注释与交付报告都写了）：**变截面构件桩号处的中间结点**
   客户端看不到，Link 端点恰好落在桩号上时可能**多报**一条悬空警告。
   要彻底消除这条边界，需要服务端把派生 warning 随编辑响应返回。

## 复现

> 脚本从**干净的演示进程**开始（文档里不应已有 Link；撤销点只保留最近一次，
> 第二次运行前必须重启服务进程）。

```bash
cd /home/zhuoju36/software-automation/bio-wt/linkui
# 1) 构建（客户端按构建产物/源码由示例服务下发，但工作台与 i18n 需要 dist）
./node_modules/.bin/tsc -b

# 2) 起演示服务（全新进程；端口与脚本一致）
PORT=5299 \
FEMRS_MODULE=/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js \
node examples/bio-demo-web/server.ts

# 3) 另一个终端：跑验收（截图 + 日志写在 docs/ui-mockups/real/）
node docs/ui-mockups/real/p39-acceptance.mjs
```

脚本在画布上取 4 个 `.bio-vcursor` 落点读数拟合“屏幕 → 工作平面(z=0)”单应
矩阵，再用真实 pointer 事件点节点/网格点——走的是界面的吸附与状态机，而不是
直接调 API。列宽在脚本里调到 420px（用户可拖宽），否则默认 248px 左栏放不下
“编号 + 名称 + 坐标 + 刚度摘要 + 删除”。
