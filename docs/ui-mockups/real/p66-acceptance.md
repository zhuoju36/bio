# p66 真机验收：点画提示条移到画布底部（坐标读数右侧同一行）

日期：2026-11-25　分支：`feat-draw-hint`　基线：`7034a5c`
端口：**5181**（`PORT=5181 BIO_DATA_DIR=/tmp/bio-p66 node examples/bio-demo-web/server.ts`；
Playwright Chromium 1234，脚本 `docs/ui-mockups/real/p66-acceptance.mjs`）

## 要解决的问题

点画（建模 → 构件 / 节点 / 支座 / 连接）的"下一步 / 长度 / 取消"一直写在画布
顶部 32px 的满宽提示条（`.bio-vprompt`，`top:48px`）。点画时鼠标在画布中下部，
用户要来回抬头看提示；底部左下角明明有一行坐标读数（`.bio-vcursor`），右侧却
空着。本轮把**点画提示**移到底部坐标读数右侧，与读数同一行；顶部提示条保留给
其它一次性回执（视图页命令回声、删除/连接反馈、点画成功回执）。

## 契约

### 底部一行（`viewport.js`）

```css
.bio-vbottom {
  position:absolute; left:12px; right:12px; bottom:12px;
  display:flex; align-items:center; gap:8px;
  pointer-events:none; z-index:14;
}
.bio-vcursor { flex:0 0 auto; … }   /* 不再 position:absolute/left/bottom */
.bio-vhint   { flex:1 1 auto; min-width:0; display:none; height:32px; }
```

- `.bio-vcursor` 只是普通 flex 项：内部"X/Y/Z 一行 + 平行提示第二行"、数值 span
  的 `min-width:9ch`、`tabular-nums` 全部不变；`bottom:12px` 由外层行承担，
  读数的底边仍在原位置。
- `.bio-vhint` 用**独立的** `createPromptBar(hintHost)` 实例（`drawPromptBar`），
  样式/内容与顶部提示条同一份组件：状态图标、message、hint、`取消 Esc`；
  宽度由 flex 占满读数右侧空白，超长文案走 `prompt.js` 既有的
  `min-width:0` + `text-overflow:ellipsis`。
- 命名：局部变量叫 `drawPromptBar` 而不是 `drawPrompt`——后者已被
  `draw.js` 的纯函数（状态 → 文案）占用。

### 路由：哪些提示在哪

| 提示 | 通道 | 说明 |
|---|---|---|
| 点画中的下一步 / 长度 / 点画错误 | **底部** `.bio-vhint` | `updateDrawPrompt` 两处 error/command 改到 `drawPromptBar` |
| 点画退出 / 结束 | **底部** idle | `drawState.mode === null` 时 `drawPromptBar.idle()`；顶部回执不受影响 |
| 点画成功回执（`notifyDraw`，"构件 #7 已创建"） | 顶部 1.8s（不变） | 不在本轮两处范围内，保留原样；计时到点主动 `prompt.idle()`（node 模式留在绘制态也不会常驻） |
| 建模命令退出消息（"已退出绘制"，走 `flash`） | 顶部（不变） | |
| 视图页命令回声（显示荷载 / 缩放 / 工作平面…） | 顶部（不变） | 回归见截图 04 |
| 删除 / 连接 / 模型锁反馈 | 顶部（不变） | |
| 结果页视图 / 振型回声 | 顶部 toast（不变） | |

路由判断收在纯模块 `packages/bio-plugin-struct/client/draw-hint.js`：

```js
syncDrawPrompt({ state, top, bottom, noticeTimer, cancel })
  → 'idle' | 'skipped' | 'command' | 'error' | 'none'
```

- 先判 `mode === null` → 底部 idle。**退出优先于顶部回执**：否则在成功回执的
  1.8s 内按 Esc 退出，底部会永远停在上一条提示（没有后续 render 清它）。
- 顶部 `prompt.state === 'command'` 且 `noticeTimer !== 0` 时返回 `skipped`，
  保留底部上一条（成功回执在顶部显示期间不抢）。
- 配套改动：`notifyDraw` 的 1.8s 计时器到点后**主动** `prompt.idle()`。以前
  node 模式（单击建节点、继续留在绘制态）靠下一次 `renderDraw` 用点画提示
  覆盖顶部回执；点画提示搬到底部后不覆盖顶部了，不主动收就会一直挂着。
- 路由做成纯函数是为了在无 three 的 Node 里可测（与 `controls.js` 同一先例：
  纯函数 + 一条 `viewport.js` 源码断言）。

`draw.js` 的文案生成、坐标读数格式化、toast、结果视图、功能区均未改。

## 测试

| 命令 | 结果 |
|---|---|
| `./node_modules/.bin/tsc -b` | 通过（无输出） |
| `node --test packages/bio-plugin-struct/client/*.test.js` | **447/447**（基线 439，+8） |
| `node --test packages/bio-plugin-struct-workbench/client/test/*.test.js` | **678/678**（不变） |
| `pnpm run typecheck` | 通过 |
| `node scripts/i18n-coverage.mjs` | **60.5%**（1588/2626） |

新增 `packages/bio-plugin-struct/client/draw-hint.test.js`（8 条）：

- 进入点画只写底部（顶部 `calls` 为空、state 保持 idle）；
- 第一点后底部 message=终点、hint 带实时长度；
- 退出点画底部立即 idle，且**即使顶部回执仍在 1.8s 内**；
- 回执显示期间返回 `skipped`、不重写底部；
- 点画错误走底部 error + 同一 `cancel` 回调；
- 畸形 state 不抛、不误写顶部；缺底部实例给可操作错误（英文开发期错误，
  避免新增未收录中文字面量拉低 i18n 覆盖率）；
- 源码断言：`.bio-vbottom` / `.bio-vhint` / 独立 `drawPromptBar` 真被接上，
  读数被 `bottomRow.append(...)` 且 CSS 改成 `flex:0 0 auto`（9ch 定宽仍在），
  顶部 `top:48px;height:32px` 不变，`updateDrawPrompt` 不再调用顶部 prompt。

既有测试未放宽。

## 真机量到的几何（1600×1000，画布 1034×659）

| 状态 | 坐标读数（left/right/bottom/width） | 底部提示（left/right/top/bottom/height） | 左差 | 右差 | 垂直中心差 |
|---|---|---|---|---|---|
| 进入点画 | 263 / 533.78 / 769 / 270.78 | 541.78 / 1273 / 737 / 769 / 32 | **0.00px** | **0.00px** | **0.00px** |
| 第一点后（长度 5.831 m） | 263 / 533.78 / 769 / 270.78 | 541.78 / 1273 / 737 / 769 / 32 | **0.00px** | **0.00px** | **0.00px** |
| Esc 退出后 | 263 / 533.78 / 769 / 270.78 | `display:none` | — | — | — |

口径：左差 = 提示左沿 − (读数右沿 + 8)；右差 = (画布右 − 12) − 提示右沿。
坐标读数宽度全程 **270.78px**（数值 span 仍是 3 个 `9ch`），提示出现、长度从
"移动光标预览长度"变成"长度 5.831 m"、退出收起，都没有挤动读数。
提示隐藏后底部行高度 32px → 30.5px（由读数决定），读数的底边仍是 769px
（`bottom:12px` 不变），只有 0.75px 的垂直回中——鼠标扫画布时不会跳宽。

### 窄窗口（1100×800，画布 534×459）

| 读数 | 提示 | 左差 | 右差 | 垂直中心差 | 读数宽 |
|---|---|---|---|---|---|
| 263 / 533.78 / 568.25 / 270.78 | 541.78 / 773 / 537 / 569 / 231.22 | 0.00px | 0.00px | 0.00px | **270.78px**（不变） |

画布只剩 534px 时提示条压到 231px，但 `min-width:0` 让它让位而不是把定宽的
坐标读数挤小。

## 真机断言（48/48 通过）

- 进入点画：`.bio-vhint` `display:flex`、command 态、文本"点取构件起点"、
  带"取消 Esc"；顶部 `.bio-vprompt` `display:none / idle`；
- 第一点并移动光标：底部"点取构件终点" + "长度 5.831 m"，顶部仍不可见；
- 第二点打开构件对话框（`display:block`），取消后仍留在点画态；
- Esc 退出：底部 `display:none`，坐标读数仍在并显示 `X660.2 Y637.7 Z0.0`；
- 结果页 `struct.result.none`：走 `.bio-vtoast`（`结果视图：原始模型`），
  底部提示 `none`，顶部提示 `none`；
- 视图页 `struct.view.loads`：顶部 `.bio-vprompt` `display:flex / command /
  已显示荷载`，底部提示 `none`；
- 节点模式回执：单击建节点后 2.4s，顶部提示已收起（`none/idle`），底部提示
  仍在（`flex/command`）——防止"点画回执搬家"把顶部回执留在屏上；
- 窄窗口几何同上；
- 控制台 **0 错误**。

## 截图

| 文件 | 内容 |
|---|---|
| `p66-01-draw-hint-bottom.png` | 进入点画：底部提示在坐标读数右侧 |
| `p66-02-draw-hint-step2.png` | 第一点后：终点 + "长度 5.831 m"，读数不跳宽 |
| `p66-03-exit-clean.png` | Esc 退出后：底部提示消失，只剩坐标读数 |
| `p66-04-view-prompt-top.png` | 视图页「显示荷载」仍是顶部 32px 提示条 |

日志：`p66-verify-log.txt`（逐条 PASS 与量到的左/右/中线/宽度）。
复现：`node docs/ui-mockups/real/p66-acceptance.mjs`（服务需跑在 5181）。

## 遗留 / 已知边界

1. **右下 gizmo**：按任务书提示条右沿要贴到画布右 − 12px，点画时它会覆盖
   右下角 92×92 gizmo 的下部约 30px（gizmo 本身未动）。退出点画即恢复；
   若后续觉得挡视线，可给 `.bio-vhint` 加 `right:110px` 之类，但会违反本轮
   "占满坐标读数右侧空白"的契约，需另行裁决。
2. **更窄的画布**（画布宽度 < 读数宽 + 32px，约 < 300px）：读数 `flex:0 0 auto`
   不缩，提示条会压到 0 宽；`.bio-viewport` 的 `overflow:hidden` 会裁掉。
   实测 534px 画布下仍有 231px 提示；本轮没有在真实窗口里压到 300px 以下
   （演示外壳三栏的最小宽度先到极限）。
3. **超长文案**：底部提示与顶部共用同一套 message 省略规则（`min-width:0` +
   ellipsis + `title` 悬停全文）。本轮点画文案（下一步/长度）远短于窄窗口
   231px 配额，未触发省略；改点画文案时仍由组件兜底。
4. **点画成功回执仍在顶部**：`notifyDraw` 的"构件 #7 已创建"不属于任务书
   指定的两处（`updateDrawPrompt` 的 error/command），本轮未搬；只补了"到
   1.8s 主动收起"，避免 node 模式留在绘制态时顶部回执常驻。下一轮若要
   "点画的所有反馈都在底部"，需要单独裁决回执停留时长与 1.8s 计时归属。
5. **底部提示条的指针事件**：`prompt.js` 会给宿主 `pointer-events:auto`
   （按钮可点），所以点画时底部 32px 条会截获落在其上的画布点击；与顶部提示条
   同一行为。Esc 与画布其它位置不受影响。
