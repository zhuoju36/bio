# 时程分析界面验收证据（feat-time-history）

> 这些截图是**真实浏览器**（Playwright + 本机 Chromium）打开
> `examples/bio-demo-web`（端口 5299，本分支代码）后逐条操作截下来的，
> 不是手绘或拼贴。控制台错误见 [`th-06-console-errors.txt`](th-06-console-errors.txt)
> （本次为 **0**）。同一次会话读到的关键数据落盘在
> [`th-verify-log.txt`](th-verify-log.txt)，截图脚本是
> [`th-acceptance.mjs`](th-acceptance.mjs)。
>
> 环境里没有系统 Chrome，用的是 `/home/zhuoju36/.cache/ms-playwright/` 下的
> Chromium（Playwright 1.59 的浏览器版本与缓存版本不一致，脚本用
> `executablePath` 显式指定）。复现见文末。

## 操作产生的文档状态

演示工作区（门式刚架：4 构件 / 5 结点 / 2 固定支座，C30）里最终有：

| 实体 | 类型 | 说明 |
|---|---|---|
| `恒载` / `风载` | `linear-static` | 夹具原有 |
| `时程` | `time-history`（`linear` + `direct`，dt=0.01，steps=100） | 截图流程里**新建** |
| `模态` | `modal`（10 阶） | 第 ⑤ 条"模态叠加被内核拒绝"需要一条可引用的模态工况 |

第 ①~④ 条保存后的时程荷载（`/api/struct/state` 原样，见 `th-verify-log.txt`）：

```json
{"target":{"member":2,"end":"i"},"dof":2,"kind":"trig","a":1000,"b":0.5,"c":0}
```

求解后状态表：`恒载 / 风载 / 时程 / 模态` 中，`时程` 在 ⑤ 之前都是
`finished`；设成 `method:'modal'` 后按求解器能力边界变成 `not-finished`，
原因原文进结果面板（不是界面改写）。

## 六条验收的对应证据

| # | 验收项 | 截图 / 证据 |
|---|---|---|
| 1 | 新建时程工况（dt=0.01、steps=100、线性+直接积分），加一条「构件 #1 i 端 UZ 常数 1000 N」→ 保存成功 | [`th-01-case-dialog.png`](th-01-case-dialog.png)：类型=时程 / 线性 / 直接积分 / dt=0.01 / steps=100；时程荷载行 = `#1 柱 · C1 (0,0,0)→(0,0,4)` + `i 端` + `UZ` + `常数（a）` + `1000`。落盘证据：`/api/struct/state` 的 `loadCases` 多了一条 `time-history`（原文见 `th-verify-log.txt` 第 ① 行）。 |
| 2 | 求解 → 峰值表 + 时间-位移曲线，曲线横轴 0–1.0 s | [`th-02-solved-curve.png`](th-02-solved-curve.png)：右栏「时程结果（工况「时程」）」有峰值表（自由度 / 位置 / 峰值位移·转角）、曲线说明行 `横轴 t (s)：0 – 1 s（101 帧，dt = 0.01 s）｜纵轴：位移 (mm)`，canvas 上画了 `t (s)` 与 `位移 (mm)` 轴与折线。 |
| 3 | 把施加点改成另一构件端点 → 峰值随之变化 | [`th-03-target-changed.png`](th-03-target-changed.png)：施加点从 `#1 i`（固定支座）改成 `#2 i`（梁端、柱顶结点）后重算，峰值表从**全 0** 变成非零（如 `结点 2 · uZ = 1.657e-3 mm`），曲线从零线变成振荡响应。两次运行的峰值原文见 `th-verify-log.txt` 第 ②/③ 行（逐自由度对比）。 |
| 4 | 波形改成 `trig`（周期 0.5 s）→ 曲线出现振荡 | [`th-04-trig-curve.png`](th-04-trig-curve.png)：正弦形状在 1 s 内**恰好 2 个周期**（T=0.5 s）；`canvas.dataset` = `{dof:"8", points:"101", tMax:"1", unit:"mm"}`。 |
| 5 | 时程工况设成 `method:'modal'` → 求解显式报错，错误原文可见 | [`th-05-modal-error.png`](th-05-modal-error.png)：右栏「时程结果」红框原文 = `时程工况 "时程" 使用 method='modal'（模态叠加 / FNA）：femrs 的 solveTransient 是**直接积分**入口，没有模态叠加；按直接积分算会得到另一套数值却自称模态法结果。请改用 method: 'direct'，或等模态叠加落地。` ——与求解器抛出的消息逐字一致，界面没有改写。 |
| 6 | 控制台 0 错误 | [`th-06-console-errors.txt`](th-06-console-errors.txt)：`[]`。 |

## 一个必须说明的物理事实（不是缺陷）

第 ①/② 条按验收原文把荷载加在 **构件 #1 的 i 端 UZ**——在门式刚架夹具里，
`#1 i` 是**固定支座结点**（`Support.preset: 'fixed'`，六个自由度全约束）。
荷载作用在已约束的自由度上，结构不会产生任何位移，所以第 ② 条的峰值表必然
是全 0、曲线是零线（求解器仍然正常返回 `steps+1` 帧历史，横轴 0–1 s 正确）。

第 ③ 条把施加点改到 **构件 #2 的 i 端**（柱顶结点，自由）后，峰值立即变成
非零——这正是"作用点变了"的证据。若要看**非零波形**，请看第 ③/④ 条截图。

## 复现

> 脚本从**干净的演示进程**开始（文档里不应已有名为「时程」/「模态」的工况，
> 否则第二次保存会因重名被服务端拒绝）。重跑前重启服务进程。

```bash
# 1) 本分支代码起演示（5299；5199 上可能有别的 worktree 的服务）
cd /home/zhuoju36/software-automation/bio-wt/th
FEMRS_MODULE=/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js \
  PORT=5299 node examples/bio-demo-web/server.ts

# 2) 另一个终端（脚本用 Playwright 显式指定缓存里的 Chromium）
node docs/ui-mockups/real/th-acceptance.mjs
```

Playwright 启动参数：

```js
chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
```

截图时把右栏宽度临时调到 640px（`.bio-shell` 的 `--bio-right-width`）以便
同时看到峰值表与曲线；这只是一次性截图设置，不改变产品布局。
