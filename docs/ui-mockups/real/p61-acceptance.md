# p61 真机验收：结果视图回声改为顶部居中小 toast

日期：2026-11-25　分支：`feat-result-toast`　基线：`5c7a4fb`
端口：**5186**（`PORT=5186 BIO_DATA_DIR=/tmp/bio-p61 node examples/bio-demo-web/server.ts`；
Playwright Chromium 1234，脚本 `docs/ui-mockups/real/p61-acceptance.mjs`）

## 要解决的问题

点结果页的 10 个视图（原始模型 / 变形 / 弯矩 M_y·M_z / 剪力 V_y·V_z / 轴力 /
扭矩 / 应力 / 振型）时，`run()` 末尾的 `say(...)` 走 `report → flash`，把
"结果视图：…" 写进画布顶部 **32px 满宽提示条**（`.bio-vprompt`）。提示条是给
**绘制命令 / 需要取消的交互**用的：带「取消 Esc」、`idle` 时整条隐藏。结果
视图只是"切换成功"的回声，不需要撤销，却占了整条画布顶部，干扰大。

本轮把它改成与图例 HUD 同一行的**顶部居中小 toast**，淡入淡出；视图页命令
（显示模式 / 图层 / 缩放 / 预设 / 工作平面）**继续走提示条**，不扩大范围。

## 契约

### 纯模块 `packages/bio-plugin-struct/client/toast.js`

```js
createToast(host, { holdMs = 1200, fadeMs = 200, timers }) -> {
  show(message): boolean,
  hide(),
  destroy(),
  get visible,
}
```

- `show`：写文本 → 可见（opacity 1）→ `holdMs` 后置 opacity 0（开始淡出）
  → `fadeMs` 后 `display:none`；
- 连续 `show`：清掉上一轮 hold/fade、替换文本、从新消息重新计时（不排队、
  不叠加）；空串 / 非字符串忽略且不打断正在显示的旧消息；
- `timers.setTimeout / clearTimeout` 可注入，`toast.test.js` 用假 timer 断言
  hold/fade 顺序与次数；
- `createResultToast({ toast, notify })`：结果类命令的反馈路由——`toast()`
  返回 true 就只走 toast；视口未挂载（返回 false）才退回 `api.notify`。

默认时序：**hold 1200ms + fade 200ms**；CSS `transition: opacity 180ms ease`
（`fadeMs` 必须 ≥ 过渡时长，否则会在透明度走完前把元素摘掉）。

### 视口 `.bio-vtoast`

`viewport.js` 在画布顶部创建单个 `.bio-vtoast`，样式：

```css
position:absolute; top:10px; left:50%; transform:translateX(-50%);
max-width:min(360px,40%); padding:4px 12px; border-radius:999px;
background:rgba(13,18,24,.92); border:1px solid #26313d; color:#d8e2ec;
font:11px/1.5 ...; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;
pointer-events:none; opacity:0; display:none; transition:opacity 180ms ease;
box-sizing:border-box; z-index:16;
```

`box-sizing:border-box` 让 360px 上限包含 padding/border（实测宽 ≤ 360px）。
`viewportCommands.toast(message)` 暴露给路由，视口未挂载时返回 `false`。
挂载时创建实例、卸载时 `destroy()`（清计时 + 清 DOM）。删除/释放/模型锁等
视口既有临时回执也走同一个元素，画布上不再有两种浮动提示。

### 路由（`index.js`）

| 命令 | 反馈通道 |
|---|---|
| 结果页 10 条视图（`createResultCommands`） | `toastResult` → 顶部 toast |
| 振型 / 阶次（`createModeCommands`） | `toastResult` → 顶部 toast |
| 视图页 10 条（`createViewCommandRegistrar`） | `flash` → 32px 提示条（不变） |
| 建模点画（`createModelCommandRegistrar`） | `flash` → 32px 提示条（不变） |
| 视口未挂载（任一通道） | `api.notify(message)` 兜底 |

### 文案

- 结果视图：沿用原短文案 `结果视图：弯矩 M_z` / `结果视图：原始模型` …
- 振型 / 阶次：改为**短文案** `第 1 阶振型：f = 8.200 Hz`（从
  `modePromptText()` 截到第一个逗号，缺频率时只写 `第 1 阶振型`）。
  原先的「按最大幅值归一化显示（原始幅值无量纲）」在单行 360px pill 里会把
  阶次/频率截掉：归一化说明仍由画布图例（`struct.viewport.legend.mode`）与
  色标标题承担；未收敛警告由工作台结果面板的
  `workbench.results.modal-unconverged` 承担，信息没有丢。

## 真机断言（`p61-verify-log.txt`，131/131 通过）

### 结果页 10 个视图逐一点击

每次点击后：`.bio-vprompt` 保持 `display:none` / `data-state=idle`；
`.bio-vtoast` 出现、文本正确、`opacity:1`。画布（1600×1000 窗口下）宽 1034px。

| 视图 | toast 文本 | 实测宽度 | 宽/画布 | 中心偏移 | top |
|---|---|---|---|---|---|
| 原始模型 | 结果视图：原始模型 | 125.00 px | 12.1% | 0.00 px | 10.00 px |
| 变形 | 结果视图：变形 | 103.00 px | 10.0% | 0.00 px | 10.00 px |
| 弯矩 M_y | 结果视图：弯矩 M_y | 128.00 px | 12.4% | 0.00 px | 10.00 px |
| 弯矩 M_z | 结果视图：弯矩 M_z | 127.27 px | 12.3% | 0.00 px | 10.00 px |
| 剪力 V_y | 结果视图：剪力 V_y | 126.03 px | 12.2% | 0.00 px | 10.00 px |
| 剪力 V_z | 结果视图：剪力 V_z | 125.30 px | 12.1% | 0.00 px | 10.00 px |
| 轴力 N | 结果视图：轴力 N | 114.73 px | 11.1% | 0.00 px | 10.00 px |
| 扭矩 T | 结果视图：扭矩 T | 113.22 px | 11.0% | 0.00 px | 10.00 px |
| 应力 | 结果视图：应力 | 103.00 px | 10.0% | 0.00 px | 10.00 px |
| 振型 | 当前结果没有模态数据（先做模态分析） | 224.00 px | 21.7% | 0.00 px | 10.00 px |

- 最大宽度 **224.00 px**（≤ 360px；< 画布宽 50% = 517px）；
- 最大水平中心偏移 **0.00 px**（≤ 1px）；
- top 偏差 **0.00 px**（与 HUD 同一行）；
- 每次点击后提示条均为 `none/idle`，没有一条结果回声写进满宽提示条。

说明：当前 fixture（门式刚架）没有模态结果，所以振型的真机回执是
"先做模态分析"的明确原因；有模态数据时的短文案
`第 1 阶振型：f = …` 由 `mode-commands.test.js` 的 `modeToastText` 用例覆盖。
阶次下拉在无模态数据时禁用，因此真机未触发 `select()` 路径（同一 `toastResult`
路由；`select()` 的 report 由单测覆盖）。

### 淡入淡出（页面内 requestAnimationFrame 采样 108 帧）

| 事件 | 实测时间（从点击起） |
|---|---|
| toast 首次可见 | 15.0 ms |
| opacity 到达 1 | 15.0 ms |
| 开始淡出（`data-state=fading`） | 1208.5 ms |
| `display:none` | 1424.6 ms |
| fade 计时器间隔 | 216.1 ms |

淡出中间帧采样到 9 个 opacity 值（0.739 / 0.532 / 0.362 / 0.237 / 0.148 /
0.085 …），证明是 opacity 过渡而不是直接消失；CSS computed
`transition: opacity 0.18s`。约 1.4–1.6s 后完全隐藏。

### 快速连点

依次点击变形 → 弯矩 M_y → 弯矩 M_z → 剪力 V_y → 剪力 V_z：

- 画布上 `.bio-vtoast` **只有 1 个**（不堆叠）；
- 文本只剩最后一条 `结果视图：剪力 V_z`；
- 提示条仍 `none/idle`；随后同样按时隐藏。

### 视图页回归

切到视图页点「显示荷载」：`.bio-vprompt` 为 `flex` / `command`，文本
`▸已显示荷载取消 Esc`；`.bio-vtoast` 保持 `none`。视图页命令**没有被误改**
成 toast，再点一次还原图层状态。

### 控制台

0 错误（软件 WebGL 的 GPU stall 是 `log`/warning，不是 error）。

## 截图

| 文件 | 内容 |
|---|---|
| `p61-01-toast-fade-in.png` | 点「变形」后刚出现的 toast（读取时 opacity 0.000、state shown；截图落帧已在淡入中） |
| `p61-02-toast-hold.png` | 点「弯矩 M_z」保持态，opacity 1、宽 127.27px、中心偏移 0.00px |
| `p61-03-toast-gone.png` | 保持 + 淡出结束后：toast `display:none`，画布顶部无提示条 |
| `p61-04-prompt-still-used-by-view.png` | 视图页「显示荷载」：仍是 32px 满宽提示条（带「取消 Esc」），toast 不出现 |

## 验证

| 命令 | 结果 |
|---|---|
| `./node_modules/.bin/tsc -b` | exit 0 |
| `node --test packages/bio-plugin-struct/client/*.test.js` | **439/439**（基线 424 + toast 14 + 振型短文案 1） |
| `node --test packages/bio-plugin-struct-workbench/client/test/*.test.js` | **675/675** |
| `pnpm run typecheck` | exit 0（后台任务） |
| `node scripts/i18n-coverage.mjs` | **60.1%**（1566/2607，未低于基线 60.1%） |

## 范围与遗留

- 视图页命令、建模点画命令仍走提示条；本轮**没有**把它们改成 toast（按任务
  范围）。
- 结果页的「结果表」命令与「报告…」占位仍在 `createResultCommands` 里，
  因此「结果表」的回执也走 toast；这是与结果页共用一个注册器的最小实现。
- 视口原有的删除/释放/模型锁临时回执原本是另一个 `.bio-vtoast`（top 48px、
  琥珀色、2600ms）。为避免同一画布出现两个同名飘层，本轮统一成同一个元素：
  位置/样式/时序只有一份，保持时长由 2600ms 变为 1200ms。模型锁同时仍写
  提示条，信息不丢。
- 振型真机的"有模态数据"成功路径未在 fixture 上触发（当前工作区没有模态
  结果）；短文案（含缺频率时不编造 Hz）由 `modeToastText` 单测覆盖。
- 振型短文案不再重复未收敛警告：工作台结果面板已有
  `workbench.results.modal-unconverged` 的完整提示。
