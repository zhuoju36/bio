# p62 真机验收：勾选圆点前移 + 分组首末外侧分隔线

日期：2026-11-25　分支：`feat-ribbon-dot`　基线：`5c7a4fb`
端口：**5185**（Playwright Chromium，`docs/ui-mockups/real/p62-acceptance.mjs`，
`deviceScaleFactor: 2`，截图均为 2x）

## 一、改动

### 1. 勾选指示：✓ → 6px 实心圆点，并移到 icon 之前

| 项 | 值 |
|---|---|
| 圆点尺寸 | **6 × 6 px**（实测 computed `::before` width/height 均为 6px） |
| 形状/颜色 | `border-radius: 50%`；`background: var(--bio-ribbon-accent)` = `rgb(76, 194, 255)` |
| 未勾选 | 圆点 `opacity: 0`，槽仍占满 `1em`（小按钮实测 12.5px = font-size），宽度不变 |
| 小按钮 DOM 顺序 | `check → icon → title`（`button.childNodes` 索引 0/1/2），圆点在 icon 左侧、文字之前 |
| 大按钮位置 | 槽仍 `position: absolute`（`top: 2px; left: 8px`），圆点在 icon 左上角；不参与 flex，标签 `max-width: 52px` 不被压缩 |
| 无障碍 | 槽继续 `aria-hidden="true"`；带 `checked` 的按钮同步 `aria-pressed="true|false"`，读屏可听到开关态 |

实现：删除 `checkedMark()` 的字符串返回，改为 `resolveChecked()` 布尔求值；
`createButton()` 与 `refresh()` 都只 `check.classList.toggle('is-on', on)`，不写文字、
不重建按钮。`'✓'` 字面量已从勾选路径删除（`draw.js` 里旧的未注册分支不在本任务范围）。

### 2. 分组面板首组左侧 / 末组右侧分隔线

```css
.bio-shell-ribbon-group:first-child { border-left: 1px solid var(--bio-ribbon-line); }
/* 删除 .bio-shell-ribbon-group:last-child { border-right: none } */
```

- 颜色 `rgb(38, 49, 61)`，与组间线完全一致；组高 86px（内容区 94px 的既有契约
  `3 + 70 + 4 + 12 + 4 + 1` 不变），首/末线与组间线同高。
- 内容区自身没有左右边框（实测 `0/0`），首组左线在 `body.left + 8px`（内容区
  padding 左 8px），不会与容器形成双线。
- 代价：首组 +1px（左线）、末组 +1px（右线），面板总宽 +2px；**按钮宽度全部不变**，
  `flex-basis` / `flex: 0 0 auto` / 横向滚动行为未动。

## 二、真机断言（`p62-verify-log.txt`：**506/506 通过，控制台 0 错误**）

用 DOM `click()` 触发（不用 locator.click，避免自动滚入视口污染位置测量）。
每个按钮记录 `getBoundingClientRect()`、槽的 computed width、`::before` 的
尺寸/颜色/opacity。

### 勾选圆点与宽度（结果页 10 个视图按钮逐个点击）

| 按钮 | 点击前宽 | 点击后宽 | 按钮 Δ | 组跨度 Δ | 组左沿 Δ |
|---|---|---|---|---|---|
| `none` / `deformation` / `mode` | 98.50 | 98.50 | **0.00** | **0.00** | **0.00** |
| `moment-my` / `moment-mz` / `shear-y` | 100.52 | 100.52 | **0.00** | **0.00** | **0.00** |
| `shear-z` / `axial` / `torsion` | 98.52 | 98.52 | **0.00** | **0.00** | **0.00** |
| `stress` | 74.50 | 74.50 | **0.00** | **0.00** | **0.00** |

- 结果页最大按钮宽 Δ / 组总宽 Δ / 组左沿 Δ 均为 **0.00px**；组跨度恒 661.05px。
- 每次点击后结果页恰好一个圆点（`.bio-ribbon-check.is-on`）显示；
- 槽 `textContent` 始终为 `""`，DOM 里没有 `✓` 字形；槽宽勾选前后同为 12.5px；
- 圆点实测 6×6px、`50%`、`rgb(76, 194, 255)`，与 `--bio-ribbon-accent` 相同；
- 小按钮圆点中心在 icon 左侧（如 `none`：dot.cx 34.25 < icon.left 36.00）；
- 点击后按钮节点未被重建（`dataset` 探针仍在）。

### 视图页图层开关（开/关各一次）

| 按钮 | 宽度前后 | 按钮 Δ | 组宽 Δ | 组左沿 Δ |
|---|---|---|---|---|
| `loads` / `labels` | 118.00 → 118.00 | **0.00** | **0.00** | **0.00** |
| `supports` / `grid` | 98.50 → 98.50 | **0.00** | **0.00** | **0.00** |

每次开/关 `is-on` 正确翻转、`aria-pressed` 同步；勾选时圆点 6px 且在 icon 左侧，
未勾选时 `opacity: 0`。

### 建模页大按钮（构件 / 节点 / 支座 / 连接）

| 按钮 | 宽（绘制前→绘制中→退出） | 标签 |
|---|---|---|
| `member` | 56.00 → 56.00 → 56.00 | `scrollWidth 24 ≤ clientWidth 24` |
| `node` | 56.00 → 56.00 → 56.00 | `24 ≤ 24` |
| `support` | 56.00 → 56.00 → 56.00 | `24 ≤ 24` |
| `link` | 56.00 → 56.00 → 56.00 | `24 ≤ 24` |

- 大按钮槽 computed `position: absolute`；圆点中心在 icon 左上角外：
  `dot.cx 34.25 < icon.left 36.00`、`dot.cy 40.25 < icon.top 45.80`（member，视口 1600）；
- 进入/退出绘制态按钮宽度差 **0.00px**，标签不截断。

### 分组首末外侧分隔线

用运行时临时把首组 `border-left-width`、末组 `border-right-width` 置 0 还原
“改造前”，同一页面量前后值（不依赖另一份构建）：

| 标签页 | 分组数 | 首组宽（旧→新） | 末组宽（旧→新） | 面板宽（旧→新） | 线高 | 线色 |
|---|---|---|---|---|---|---|
| 定义 | 5 | 135.00 → 136.00（+1） | 218.00 → 219.00（+1） | 668.00 → 670.00（+2） | 86.00 | `rgb(38, 49, 61)` |
| 结果 | 5 | 170.00 → 171.00（+1） | 102.52 → 103.52（+1） | 681.05 → 683.05（+2） | 86.00 | 同上 |
| 建模 | 4 | 193.00 → 194.00（+1） | 76.00 → 77.00（+1） | 635.00 → 637.00（+2） | 86.00 | 同上 |

- 三个标签页首组左线、末组右线、组间线均 1px 且同色同高；容器左右边框为 0；
- 首/末组按钮宽度在改造前后完全相同（如定义页 56/56，结果页 98.5/82.52）；
- 首组左线位置 = `body.left + 8px`（内容区左 padding），不贴容器外框、无双线；
- 窄窗口（640px）下内容区 `scrollWidth 686 > clientWidth 640`，滚到最右
  （`scrollLeft 46 / max 46`）后末组右线仍在可见区：`lastRight 632.00`，
  内容区右沿 640.00（右侧 8px 为内容区 padding），线仍为 1px。

## 三、截图

| 文件 | 内容 |
|---|---|
| `p62-01-dot-before-icon.png` | 结果页「弯矩 M_z」按钮裁切放大 @2x：蓝色 6px 实心圆点在 icon 左侧 |
| `p62-02-small-toggle.png` | 视图页：显示荷载/网格勾选，圆点在 icon 前；首末外侧线可见 |
| `p62-03-large-draw.png` | 建模页「构件」绘制中：圆点在 icon 左上角，标签「构件」不截断；首末外侧线可见 |
| `p62-04-width-stable.png` | 结果页全屏：点击多个视图后布局不位移，M_z 的圆点在 icon 前 |
| `p62-05-group-outer-separators.png` | 定义页：首组左侧线 + 末组右侧线（与组间线同高同色） |
| `p62-06-result-separators.png` | 结果页：首组左侧线 + 末组右侧线 |
| `p62-07-ribbon-scrolled-end.png` | 640px 窄窗口横滚到最右：末组右侧线仍可见（建模页见 03） |

## 四、验证

```
./node_modules/.bin/tsc -b                                   exit 0
./node_modules/.bin/tsc --noEmit -p packages/bio-ui/tsconfig.test.json   exit 0
node --test packages/bio-ui/src/*.test.ts                    184 pass（基线 184，既有用例改写不放宽）
node --test packages/bio-plugin-struct/client/*.test.js      424 pass
node --test packages/bio-plugin-struct-workbench/client/test/*.test.js  675 pass
pnpm run typecheck                                           exit 0（后台任务）
node scripts/i18n-coverage.mjs                               60.1%（不低于 60.1%）
node docs/ui-mockups/real/p62-acceptance.mjs                 506/506，控制台 0 错误
```

提交（本分支）：

| 提交 | 内容 |
|---|---|
| `f2d2fd6` | 勾选指示改为 6px 圆点并前移到图标之前（样式/顺序/aria-pressed） |
| `0e75330` | 测试：圆点、DOM 顺序、is-on、aria-pressed、抛错降级 |
| `a09a4fb` | 分组首组左侧、末组右侧补 1px 分隔线（单独一笔） |
| 本文件所在提交 | p62 真机验收脚本、截图、日志与说明 |

## 五、遗留 / 取舍

1. **大按钮圆点位置**：仍用绝对定位（`top:2px; left:8px`）放在 icon 左上角，
   不占 flex 行高、不压缩标签。代价是圆点与 icon 之间有约 3–6px 视觉间距，
   更像左上角角标而不是紧贴 icon；若改成流内前置，会多占一行/压掉标签宽度，
   与 56×70 的既有契约冲突。当前 4 条大按钮标签都是 2 个汉字（24px），
   圆点在纵向位于按钮顶部、标签在底部，二者不重叠。
2. **首/末外侧线使每组外框各 +1px、面板总宽 +2px**：这是 1px 边框本身，不是
   布局变化；按钮宽度、组高、`flex: 0 0 auto` 与横向滚动均未改变（实测见上表）。
3. `aria-pressed` 是本次新增语义（槽仍 `aria-hidden`）。若宿主已有其他方式
   播报选中态，可去掉，不影响视觉与宽度。
4. 641–900px 宽度下定义页内容区不溢出（面板 670px < 内容区宽度），横滚断言
   因此用 **640px** 视口触发真实溢出；1600px 下三页均不横滚。
5. 任务提到的「自重」不是功能区图层命令（与 p60 结论一致），未纳入断言。
