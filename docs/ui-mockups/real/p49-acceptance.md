# 构件 β / 端部偏心的属性面板编辑（P49）

> 本文记录的是**真实浏览器**验收：Playwright + 本机 Playwright 缓存里的 Chromium
> 打开 `examples/bio-demo-web`（端口 5510，本 worktree `fix-member-beta-offsets`
> 代码）逐条操作、截图并读取 `/api/struct/state` 得到的数字，不是手绘或拼贴。
>
> - 截图：[`p49-01-beam-initial.png`](p49-01-beam-initial.png) … [`p49-07-english.png`](p49-07-english.png)
> - 控制台错误：[`p49-console-errors.txt`](p49-console-errors.txt)（本次为 **0**）
> - 实测值落盘：[`p49-verify-log.txt`](p49-verify-log.txt)
> - 可复跑脚本：[`p49-acceptance.mjs`](p49-acceptance.mjs)

## 这次修了什么

`DocumentMember` 的两个工程字段（`beta` 绕自身轴转角、`offsets` 端面刚臂偏移）
在 schema / 校验 / 派生 / kernel 都已支持，属性面板也一直只读显示；但**编辑链路
把它们丢了**：

1. `parseMemberDefinition` 只构造 `{ kind, points, sectionId, materialId }`；
2. `store.updateMember` 是整条替换 `{ ...definition, id }`。

结果是：用界面改一次截面，构件上已有的 β 与偏心被静默抹成 `undefined`。
本次分两层修：

| 层 | 做法 |
|---|---|
| HTTP（`examples/bio-demo-web/src/struct-edit.ts`） | `create` 接受可选 `beta` / `offsets`（形状与 `validateProjectDocument` 同码同文案）；`update` 改成**补丁**：缺键保持原值、显式 `null` 清空、至少一个字段 |
| store（`packages/bio-struct-model/src/store.ts`） | `updateMember(id, patch, 'patch')`：只覆盖给出的键；键存在且为 `undefined` = 删除该可选字段。缺省仍是 `'replace'`，既有调用方语义不变 |

**为什么选 store patch 而不是「HTTP 先读旧定义再合并」**：合并 + 校验 + 写入必须
在同一处完成，否则 HTTP 与批量更新各自合并，迟早出现"HTTP 保住了 β、另一条路径
又抹掉"的第二份语义。HTTP 只解析补丁，store 负责合并与入口守卫。

### HTTP 字段表（`POST /api/struct/members`）

| 字段 | create | update（补丁） | 说明 |
|---|---|---|---|
| `kind` / `points` | 必填 | 可选；给了才改 | 与 create 同一套几何校验（两点、有限数、不重合） |
| `sectionId` / `materialId` | 必填 | 可选；给了必须是存在的正整数 | `null` **不清空**（会明确报错并提示"想保持原值请省略"） |
| `name` | 可选 | 可选；`null` 清空 | 非空字符串 |
| `beta` | 可选（弧度） | 可选；`null` 清空 | 板 / 墙 → `member-beta-on-shell`；非有限数 → `member-beta-invalid` |
| `offsets` | 可选 `{ i?, j? }`（米，**全局坐标**） | 可选；`null` 清空 | 板 / 墙 → `member-offsets-on-shell`；形状非法 → `member-offsets-invalid` |

### 局部坐标约定（UI 输入）

界面按工程习惯填**局部**偏心，提交前换算成文档要求的全局坐标：

```text
e1 = (p_j − p_i) / |p_j − p_i|                 // 构件轴 i→j
e2 = h > 1e-12 ? (−dy/h, dx/h, 0) : (1,0,0)    // h = hypot(dx, dy)
e3 = e1 × e2
u  = rotate(e2, e1, β)                          // 截面横向
v  = rotate(e3, e1, β)                          // 截面竖向（水平梁 = +Z）

全局 = lx·e1 + ly·u + lz·v
局部 = [dot(g,e1), dot(g,u), dot(g,v)]
```

- **复用来源**：`@building-in-one/bio-struct-analysis` 的 `geometry.frameAxes` 定义
  `e1/e2/e3`；`@building-in-one/bio-struct-model` 的 `derive.defaultSectionFrame` 是
  `u = e2`、`v = e3` 再绕 `e1` 转 `+β`（右手定则）。
- 浏览器插件无法 import TS 包（原始 ESM 下发），所以
  `client/offsets-local.js` 是一份**公式镜像**；`client/test/offsets-local.test.js`
  直接拿服务端的 `frameAxes` / `defaultSectionFrame` 对 9 种构件 × 4 个 β
  **逐位比对（容差 0）**，镜像漂移会先让那条测试失败。
- β 与偏心**同一次保存**时，换算用草稿里的新 β 重算局部系（不是渲染时的旧 β）。
  实测 β 30°→90° 同改时，旧实现会把局部 z 落到 30° 方向（+Y 0.05），
  修正后是 +Y 0.1；这条有独立单测。

### UI 交互

- 选中**杆件**时 β 与偏心两行变成行内编辑：
  - `β` 行：只读的当前值 `30°` + `→` + 度数输入框（内部弧度，`toDisplayAngle`
    的反向；允许负值，不做 0–360 的硬限制——β 在旋转语义下可以任意多圈）；
  - 偏心行：i / j 各 3 个 mm 输入框（x 沿轴、y 截面横向、z 截面竖向），
    每个端面下方实时显示换算后的全局值 `全局：X ... / Y ... / Z ... m`；
  - `回车` 或「保存」提交整组；失败**不重绘**——用户输入原样保留，行内显示
    服务端 issues 的中文原文（一行一条）；
  - 只提交**改过的**字段：只改 β 不重发 offsets；全零偏心写成 `null` 清空；
- **板 / 墙**：这两行不出现（schema 对它们报 `member-*-on-shell`），
  选中墙 / 板时属性面板里也没有任何 `orientation-*` 输入框；
- **几何非线性**（`nonlinear-static`）与弧长法：行内显示 warning，保存时提前
  阻止并说明原因（共旋单元没有 `Iyz` 耦合、也没有刚臂）；
- 会话内记住上次成功提交的局部偏心：构件几何或 β 变化后，反算值与上次不同时
  **照实显示新值**并给出「构件几何或 β 已变化：偏心按当前局部轴重新解释
  （文档里的全局偏移未变）。」——不折成 0，也不声称没变。
  限制：刷新页面后没有基线，只显示反算值、不编造提示。

### i18n

新文案进 `client/messages.js`（中英成对，英文机翻并逐条 `// needs-review`）。
`β`、`mm`、`°`、`i` / `j` 不翻译；`i18n-catalog` 测试钉住中英 key 与占位符一致。

## 验收证据（脚本实测）

服务：`PORT=5510 BIO_DATA_DIR=/tmp/bio-p49 FEMRS_MODULE=... node examples/bio-demo-web/server.ts`。
验收文档通过 `POST /api/struct/document/open` 打开：水平梁 #1、柱 #2、墙 #3、板 #4。

| # | 动作 | 实测 |
|---|---|---|
| 1 | 选中水平梁 | 面板 β 显示 `0°`；6 个偏心输入框均为 `0`；全局预览 `X 0.000 / Y 0.000 / Z 0.000 m`（[`p49-01-beam-initial.png`](p49-01-beam-initial.png)） |
| 2 | β 填 `30`、偏心 i 的局部 x 填 `100`（mm）→ 保存 | `/api/struct/state`：`beta = 0.5235987755982988`、`offsets = { i: [0.1, 0, 0], j: [0, 0, 0] }`；面板回显局部值 `i (100, …)`、当前值 `30°`（[`p49-03-after-save.png`](p49-03-after-save.png)） |
| 3 | 再发一次**只带** `kind/points/sectionId/materialId` 的 update（旧界面改截面的请求形状） | β 与 offsets **逐位仍在**（`0.5235987755982988` / `{"i":[0.1,0,0],"j":[0,0,0]}`），面板仍显示 `30°` 与 `100 mm`（[`p49-04-section-changed-kept.png`](p49-04-section-changed-kept.png)） |
| 4 | β 填 `90`、局部 z 填 `−100` → 保存 | `offsets.i = [0, 0.1, −6.123233995736766e−18]`：局部竖向在 β=90° 后落到全局 **+Y**（[`p49-05-beta90-local-z.png`](p49-05-beta90-local-z.png)） |
| 5 | 选中墙 #3、板 #4 | 面板无 β / 偏心两行，`[data-field^="orientation-"]` 数量 = 0（[`p49-06-wall-no-rows.png`](p49-06-wall-no-rows.png)） |
| 6 | 切英文 | `Offset` / `Global:` / `Save` 为英文；`β`、`mm`、`°` 不变（[`p49-07-english.png`](p49-07-english.png)） |
| 7 | 控制台 | **0 错误**（[`p49-console-errors.txt`](p49-console-errors.txt)） |

### 局部 ↔ 全局的四条测试实际数字

| 用例 | 输入 | 实测 |
|---|---|---|
| 水平梁 `(0,0,4)–(3,0,4)`、β=0 | 局部 `(0, 0, −0.1)` | `e1=(1,0,0)`、`u=(0,1,0)`、`v=(0,0,1)` → 全局 `(0, 0, −0.1)` |
| 竖向柱 `(0,0,0)–(0,0,4)` | 局部 `(0, 0.1, 0)` | `e1=(0,0,1)`、`u=(1,0,0)`、`v=(0,1,0)` → 全局 `(0.1, 0, 0)`（局部 y 沿全局 **+X**） |
| 水平梁 β=90° | 局部 `(0, 0, −0.1)` | `u=(0,0,1)`、`v=(0,−1,0)` → 全局 `(0, 0.1, 0)`（换到 +Y） |
| 往返 `局部→全局→局部` | 4 组构件 × 4 组向量 | 最大相对误差 < `1e-12`（断言容差 `1e-12 × max(1,|分量|)`） |
| 几何变化后的反算 | 水平梁全局 `(0,0,−0.1)`；改成竖向后同一全局值 | 局部 `(−0.1, 0, 0)`，并显示「按当前局部轴重新解释」说明（不是 0） |

## 关于既有断言

没有放宽任何既有断言。唯一需要处理的是 `panel.test.js` 里对紧凑形态
`/β0°/` 的既有断言：β 行现在同时渲染**只读当前值**（`0°`）与输入框，
文本仍连续为 `β0°`，所以断言原样通过；没有改测试去迁就实现。

## 复现

```bash
cd /home/zhuoju36/software-automation/bio-wt/beta
BIO_DATA_DIR=/tmp/bio-p49 PORT=5510 \
  FEMRS_MODULE=/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js \
  node examples/bio-demo-web/server.ts

# 另一个终端
BIO_DEMO_URL=http://127.0.0.1:5510/ node docs/ui-mockups/real/p49-acceptance.mjs
```

脚本每次先通过 `POST /api/struct/document/open` 换上一份干净的验收文档，
可重复运行，不依赖重启服务。
