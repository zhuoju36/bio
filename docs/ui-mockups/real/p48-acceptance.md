# 表格波形与地面运动的界面验收（P48 / ADR-0026）

> 这些截图是**真实浏览器**（Playwright + 本机 Playwright 缓存里的 Chromium）打开
> `examples/bio-demo-web`（端口 5499，本 worktree `feat-th-ground-ui` 代码）后逐条
> 操作截下来的，不是手绘或拼贴。控制台错误见
> [`p48-console-errors.txt`](p48-console-errors.txt)（本次为 **0**）。同一次会话读到
> 的关键数据与实测值落盘在 [`p48-verify-log.txt`](p48-verify-log.txt)，脚本是
> [`p48-acceptance.mjs`](p48-acceptance.mjs)。

## 这次做了什么

工况对话框补上 ADR-0026 的两块输入：

| 输入 | 界面 | 写进文档的形状 |
|---|---|---|
| 表格波形 | 波形下拉第四项「表格（时间-幅值点）」；选中后隐藏 `a/b/c`，显示表格编辑器（逐行增删 / 粘贴 CSV / 导入 .csv / .txt / 点数与 10000 上限 / 第一处逆序标红） | `{ kind: 'table', points: [{ t, a }…] }`（**不写** `a/b/c`） |
| 地面运动 | 「时间序列荷载」之前的一段「地面运动（基底加速度，m/s²）」：启用开关、方向 UX/UY/UZ（只有平动）、与荷载相同的四种波形、复用同一个表格编辑器 | `{ dof, kind, points }` 或 `{ dof, kind, a, b?, c? }`；**不启用时整个字段不写** |

## 验收模型为什么不是「门式刚架」

第 2 条要求界面峰值与**后端 SDOF 对拍值** `3.926183e-3 m` 一致；门式刚架是多自由度
框架，没有这个参考值。脚本因此通过演示宿主自己的打开入口
`POST /api/struct/document/open` 打开一份与内核基准同口径的 **SDOF 文档**
（5 m 悬臂、固定柱脚、柱顶用弹簧支座只放开 UZ 平动），再在界面上完成工况编辑。
**验收对象是对话框**，不是建模器。

模型参数对齐 `packages/bio-struct-solver-femrs/src/femrs.integration.test.ts` 的
`GROUND_SDOF`：`ω_n = 20 rad/s`（由密度反算）、半正弦 `A = 1 m/s²`、`T = 2π/20`、
`dt = T/200`、`steps = 400`。两处"足够大"的数值是为了消除派生层的差异：

- 截面显式 `properties.Asu = Asv = 1e10 m²`：派生层对矩形截面默认给 `κ·A`
  （Timoshenko 剪切柔度，φ≈0.02），而内核基准用 Euler–Bernoulli。有限大剪切
  面积把 φ 降到 1e-13 量级。
- 柱顶弹簧 `1e15 N/m`（转动 `1e15 N·m/rad`）：文档层的支座只有"预设"，无法写出
  "只放开 UZ"的掩码，所以用大刚度近似"转动 + 其它平动固定"。集中质量没有转动
  惯量，转动自由度由静力凝聚跟随，1e15 下偏差在 3e-7 量级。

## 操作产生的文档状态

`/api/struct/state` 的 `document.loadCases` 里最终有一条 `time-history` 工况
`地震时程`（原文见 `p48-verify-log.txt` 第 ①/③ 行）：

```json
{
  "type": "time-history",
  "linearity": "linear",
  "method": "direct",
  "dt": 0.0015707963267948967,
  "steps": 400,
  "loads": [{
    "target": { "member": 1, "end": "i" },
    "dof": 2,
    "kind": "table",
    "points": [{ "t": 0, "a": 1000 }, "…共 11 点"]
  }],
  "groundMotion": {
    "dof": "UZ",
    "kind": "table",
    "points": [{ "t": 0, "a": 0 }, "…共 2001 点，半正弦"]
  }
}
```

- 荷载 `kind:'table'` 的条目里 **没有** `a / b / c`；地面运动表格同样没有；
- 未启用地面运动时（第 ① 步保存后）**没有** `spec.groundMotion` 键；
- 荷载施加在构件 #1 的 **i 端（固定柱脚）**，作用在已约束自由度上、不产生响应，
  所以第 ② 步峰值为 0；这样第 ③ 步的峰值**只来自地面运动**，可以直接与后端
  SDOF 基准对拍。

## CSV 解析规则（与 `time-series-table.js` 一致）

| 输入 | 规则 |
|---|---|
| 两列 `t,a` | 空格 / 逗号 / 分号分隔；`t` 必须严格递增 |
| 一列 `a` | 按工况的 `dt` 均匀生成 `t = 0, dt, 2dt, …`；`dt` 非法时**报错**而不是猜 0 |
| 空行 / `#` 开头 | 跳过 |
| 列数混排（第一行 2 列、后面 1 列） | 拒绝并指出行号：整份表列数必须一致 |
| 少于 2 点 / `t` 逆序或重复 / 非有限值 / 超过 10000 点 | 拒绝并给**行号 + 具体值 + 怎么修**（例如"请先重采样"） |

失败时**不覆盖当前表格**：用户看到的报错与表格内容一致，不会出现"导入了半张表"。

## 五条验收的对应证据

| # | 验收项 | 截图 / 证据 |
|---|---|---|
| 1 | 建时程工况 → 一条荷载行选「表格」→ 粘贴 11 点测试表 → 保存 → 求解成功 | [`p48-01-case-table-load.png`](p48-01-case-table-load.png)：表格编辑器、11 行数据、`11 点 / 上限 10000`；保存后 `/api/struct/state` 的 spec 见上文（`points` 11 点、无 `a/b/c`、无 `groundMotion`）。求解状态 `{"地震时程":"finished"}`（日志第 ② 行；求解结果见 [`p48-02-table-load-solved.png`](p48-02-table-load-solved.png)）。 |
| 2 | 同一工况启用地面运动 UZ 表格（半正弦 2001 点）→ 保存 → 求解 → 峰值与后端对拍 | [`p48-03-ground-motion-table.png`](p48-03-ground-motion-table.png)：启用勾选、方向 `UZ`、波形「表格」、`2001 点 / 上限 10000` 与叠加提示（「地面运动（基底加速度，m/s²）」标题与单位见 [`p48-01-case-table-load.png`](p48-01-case-table-load.png) 顶部；对话框滚动后截图）。[`p48-04-ground-motion-peak.png`](p48-04-ground-motion-peak.png)：峰值表 `结点 2 · uZ = -3.92618 mm`。**实测 `max|u| = -3.926184238e-3 m`，后端 SDOF 基准 `3.926183e-3 m`，相对差 `3.154e-7`**（日志第 ③ 行）。 |
| 3 | 切英文 → 新文案英文、单位与方向符号不变 | [`p48-05-english.png`](p48-05-english.png)：`New load case / Time history / Ground motion (base acceleration, m/s²) / Enable ground motion / Table (time–amplitude points)`；`Time step` 的单位仍是 `s`，方向仍是 `UX / UY / UZ`，切换波形后 `a` 的 unit/placeholder 仍是 `m/s²`（日志第 ④ 行逐项断言）。 |
| 4 | 非法表格（t 逆序 / 1 点）→ 保存被拦并显示可操作原因 | [`p48-06-invalid-order.png`](p48-06-invalid-order.png)：第 2 行 `t=0` 与上一行相同 → 格子红框、行内 + 表格内都写「第 2 行的时间 t=0 不大于上一行 0：时间必须严格递增…」、确定/应用禁用。[`p48-07-invalid-one-point.png`](p48-07-invalid-one-point.png)：删到 1 点 → 「表格至少需要 2 个数据点（当前 1 个）…」。取消后文档仍是荷载 11 点 / 地面运动 2001 点（日志第 ⑤ 行）。 |
| 5 | 控制台 0 错误 | [`p48-console-errors.txt`](p48-console-errors.txt)：`[]`。 |

### 第 2 条容差的说明（不藏）

界面读数 `-3.926184238e-3 m` 与后端 `3.926183e-3 m` 的相对差 `3.15e-7`，不是逐位相等；
来源是上面两处"足够大"的近似（有限弹簧刚度残差 ≈ `EI/k_rot`，以及有限剪切面积的
φ ≈ 1e-13）。这个量级比验收要求的"约 3.926 mm"小三个数量级，但如实记录：**界面没有
截断或四舍五入到后端值**，峰值表显示的是求解器给的原值 `-3.92618 mm`（mm，
显示位数由结果面板决定）。

## 复现

```bash
# 1) 本分支代码起演示（5499；5199/5299 上可能有别的 worktree 的服务）
cd /home/zhuoju36/software-automation/bio-wt/b2
FEMRS_MODULE=/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js \
  PORT=5499 node examples/bio-demo-web/server.ts

# 2) 另一个终端
node docs/ui-mockups/real/p48-acceptance.mjs
```

脚本可重复运行：每次先通过 `POST /api/struct/document/open` 换上一份**干净的**
SDOF 文档（没有名为「地震时程」的工况），因此不依赖"重启进程"。

Playwright 启动参数（本机没有系统 Chrome）：

```js
chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
```

### 两个如实记录的环境事实

1. **语言切换用持久化 key + 重载**：演示外壳没有注册 bio-ui 的「界面语言」设置分区
   （`createLanguageSettingsSection` 只在平台外壳里提供，演示 `app.js` 没挂），所以
   没有可点的语言下拉。脚本按外壳自己的持久化约定写
   `localStorage['bio-ui.locale.v1']` 再重载，然后重新打开保存过的文档。
2. **`spec.groundMotion` 的标记不进 `/api/struct/state` 快照**：演练响应
   `examples/bio-demo-web/src/time-history.ts` 只序列化 `caseName / dt / steps /
   displacements / peak`，没有 `timeHistory.groundMotion`（该标记存在于编排结果的
   `TimeHistoryOutcome` 里）。这不影响峰值验收；验收证据以 spec 与峰值为准。
