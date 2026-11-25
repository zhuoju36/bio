# p60 真机验收：功能区勾选态不再改变按钮宽度

日期：2026-11-25　分支：`feat-ribbon-check-fixed`　基线：`449d1ba`
端口：**5187**（Playwright Chromium，模块 `docs/ui-mockups/real/p60-acceptance.mjs`）

## 要修的问题

勾选态原先写在按钮标题里（`✓ 显示荷载`、`✓ 弯矩 M_z`、`✓ 绘制中`）。
结果页与视图页的小按钮**宽度自适应**，标题多两个字符就变宽，点击切换时
整组按钮一起位移。大按钮（56px 固定宽、标签 `max-width: 52px`）则会把标题
截成 `✓ 弯矩…`。

## 最终契约（bio-ui）

`RibbonCommand` 新增可选 `checked?: () => boolean`。声明后按钮里**恒定**有：

```html
<span class="bio-ribbon-check" aria-hidden="true"></span>
<span class="bio-ribbon-label">纯标题</span>
```

- 勾选槽 CSS：`width: 1em; text-align: center;`（小按钮）——勾选只换槽内
  `✓` / 空串，**槽宽与按钮宽度不变**；
- 大按钮（56×70）没有多余高度：槽绝对定位到左上角角标（`position:absolute`），
  不参与 flex 排版，标签的 `max-width: 52px` 预算不被压缩；
- 未声明 `checked` 的命令不渲染槽（DOM 与改动前一致）；
- `refresh()` 同时就地更新标签与槽，**不重建按钮**；
- `checked()` 抛错/返回非布尔：按未勾选渲染且只 `warn` 一次，不让整条 Ribbon
  起不来；下拉命令声明 `checked` 会告警忽略（槽只给普通按钮）。

## 迁移的命令（标题全部去 ✓）

| 页 | 命令 | 标题 | 勾选条件 |
|---|---|---|---|
| 视图 | `struct.view.loads/labels/supports/grid` | `显示荷载` / `显示标签` / `显示支座` / `网格` | `store.showLoads` 等 |
| 结果 | `struct.result.none/deformation/moment-my/moment-mz/shear-y/shear-z/axial/torsion/stress` | `原始模型` / `变形` / `弯矩 M_y` … | `store.resultView === view` |
| 结果 | `struct.result.mode`（振型） | `振型` | `store.resultView === 'mode'` |
| 建模 | `struct.model.member/node/support/link` | `构件` / `节点` / `支座` / `连接` | `viewport.drawState().mode === 该模式` |

注册器（`createRibbonCommandRegistrar`）按"标题 + 勾选态签名"比较：标题变才
注销重注册；**只有勾选态变**时调用一次 `api.shell.ribbon.refresh()`，功能区
就地换槽，按钮节点不重建。

## 真机断言（`p60-verify-log.txt`，167/167 通过）

用 DOM `click()` 触发（不是 locator.click：避免自动滚入视口污染位置测量）。
每个按钮记录 `getBoundingClientRect().width`、按钮组跨度（max right − min left）、
勾选槽 `textContent` 与 computed width。

| 类别 | 按钮 | 点击前宽 | 点击后宽 | 最大差 |
|---|---|---|---|---|
| 结果 | `none` / `deformation` | 98.50 px | 98.50 px | **0.00 px** |
| 结果 | `moment-my` / `moment-mz` / `shear-y` | 100.52 px | 100.52 px | **0.00 px** |
| 结果 | `shear-z` / `axial` / `torsion` | 98.52 px | 98.52 px | **0.00 px** |
| 结果 | `stress` | 74.50 px | 74.50 px | **0.00 px** |
| 结果 | `mode`（振型） | 98.50 px | 98.50 px | **0.00 px** |
| 视图 | `loads` / `labels` | 118.00 px | 118.00 px | **0.00 px** |
| 视图 | `supports` / `grid` | 98.50 px | 98.50 px | **0.00 px** |
| 建模 | `member`（大按钮，进入/退出绘制） | 56.00 px | 56.00 px | **0.00 px** |

- 结果页 10 个视图按钮逐个点击：**按钮宽 Δ = 0.00 px，按钮组总宽 Δ = 0.00 px，
  按钮组左沿 Δ = 0.00 px**（组跨度恒 661.05 px），页面不位移；每次点击后
  结果页恰好一个 ✓；
- 视图页 4 个图层开关各开/关一次：按钮宽 Δ = 0.00 px，组总宽 Δ = 0.00 px，
  组左沿 Δ = 0.00 px；
- 建模页「构件」进入/退出绘制：56.00 → 56.00 → 56.00 px，勾选槽
  `position: absolute`，标签 `scrollWidth 24 <= clientWidth 24`（未截断、不压字）；
- 勾选槽宽度恒定 = 槽的 `1em`（小按钮继承外壳字号 12.5px，故 computed 12.5px），
  勾选前后完全相同；
- 点击后按钮节点未被重建（`dataset` 探针仍在）——勾选态变化走 `refresh()`，
  不触发整条 Ribbon `renderAll()`；
- 控制台 0 错误。

说明：功能区图层只有 **显示荷载 / 显示标签 / 显示支座 / 网格**（另有显示模式）；
任务里提到的「自重」不是功能区图层命令，仓库里没有 `showSelfWeight` 之类按钮，
故未纳入宽度断言。

## 截图

| 文件 | 内容 |
|---|---|
| `p60-01-result-checked.png` | 结果页：当前视图「弯矩 M_z」勾选（✓ 在恒定槽内） |
| `p60-02-result-unchecked.png` | 切到「变形」后：「弯矩 M_z」未勾选，宽度不变（100.52 → 100.52） |
| `p60-03-layer-toggle.png` | 视图页：「显示荷载」「网格」勾选 |
| `p60-04-draw-state.png` | 建模页：「构件」绘制中，左上角 ✓，标签「构件」不截断 |

## 验证

```
./node_modules/.bin/tsc -b                          exit 0
node --test packages/bio-ui/src/*.test.ts           184 pass（基线 180，+4）
node --test packages/bio-plugin-struct/client/*.test.js   418 pass
node --test packages/bio-plugin-struct-workbench/client/test/*.test.js  655 pass
pnpm run typecheck                                  exit 0（后台任务）
node scripts/i18n-coverage.mjs                      59.5%（不低于 59.5%）
node docs/ui-mockups/real/p60-acceptance.mjs        167/167，控制台 0 错误
```

## 遗留 / 风险

1. **大按钮的勾选槽是左上角角标**（绝对定位）。目前只有建模页 4 条大按钮声明
   `checked`，标签都只有 2 个汉字，实测不截断；若将来有更长的标签（> 24px
   可视宽度）同时声明 checked，角标可能压到图标区域——届时应给大按钮标签
   预留左上角 1em，而不是把槽改回流内。
2. **窄窗口**：功能区内容区本来就是 `bio-scroll-x`（横向滚动、不换行）。勾选槽
   让小按钮恒定多了约 1em 宽，结果页 10 个按钮在 1600 宽屏仍是 661.05px 的组宽；
   更窄的窗口会更早出现横滚，但**点击切换不再引起组内位移**（本次目标）。
3. `packages/bio-plugin-struct/client/draw.js` 的 `drawCommandTitle(mode, state)`
   仍保留"激活态返回 `✓ …`"的分支（该文件不在本任务所有权内）。本分支的建模
   命令只用它的"未激活"分支取纯工具名（`state = null`），并用自己的 `checked()`
   表达绘制态，因此**不存在任何注册命令的标题带 ✓**（有全局断言钉住）。
4. 真机验收脚本用 DOM click 触发，覆盖的是真实事件处理与真实布局；Playwright
   的"用户式"点击（含滚动/命中测试）不在本脚本内，p58 等脚本已覆盖该路径。
