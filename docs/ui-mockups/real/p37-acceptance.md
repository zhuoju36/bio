# 三项 UI 优化验收（feat-ui-legend-groups / p37）

> 截图是**真实浏览器**（Playwright + 本机 Chromium）打开本分支的
> `examples/bio-demo-web`（端口 5299）后逐项操作截下来的，不是手绘或拼贴。
> 本次控制台错误见 [`p37-console-errors.txt`](p37-console-errors.txt)（**0 条**），
> 同一次会话的断言记录在 [`p37-verify-log.txt`](p37-verify-log.txt)，
> 截图脚本是 [`p37-acceptance.mjs`](p37-acceptance.mjs)。
>
> 环境里没有系统 Chrome，用 `/home/zhuoju36/.cache/ms-playwright/` 下的
> Chromium（脚本用 `executablePath` 显式指定）。为了截到滚动条，脚本额外传了
> `ignoreDefaultArgs: ['--hide-scrollbars']` 与
> `--disable-features=OverlayScrollbar`——Playwright 默认会给 Chromium 加
> `--hide-scrollbars`，不关掉这一项，验收 3 根本截不到滚动条。

复现：

```bash
cd /home/zhuoju36/software-automation/bio-wt/ui1
PORT=5299 node examples/bio-demo-web/server.ts      # 另一个终端
node docs/ui-mockups/real/p37-acceptance.mjs
```

---

## ① 色标改为右侧竖直（大值在上）

### 布局纯函数

新增 `packages/bio-plugin-struct/client/legend-layout.js`：

```js
legendLayout({ width, height, windowWidth, gizmoSize, gizmoMargin })
// → { left, top, barWidth, barHeight, tickSide: 'right',
//     tickWidth, tickGap, titleWidth, labelWidth,
//     titleHeight, titleGap, noteHeight, barTop, barBottom, degraded }
```

尺寸来自脚本/单测的实际输出：

| 场景 | barWidth | barHeight | 说明 |
|---|---|---|---|
| 1600×1000 窗口（画布 1034×659） | **20px** | **164px** | 需求 18–22 / 140–180 内 |
| 1200×800 窗口（画布 634×544） | 20px | 164px | 仍在画布内，条底到 gizmo 46px |
| 1100×800 窗口（`windowWidth < 1200`） | **18px** | **120px** | 窄窗口降级，仍不越界、不压 gizmo |
| 320×200 极小画布 | 18px | 0–若干 | `degraded: true`，**所有坐标 ≥ 0**，不抛异常 |

位置与方向：

- 竖条贴画布右缘（右侧留 12px；刻度列 56px 在条右侧），`left`/`top` 由
  画布尺寸计算；
- `legendGradientCss()` 固定输出 `linear-gradient(to top, …)`，停靠点按
  `min → max` 排列，因此**最大值在顶端**（脚本断言上→下刻度为
  `1.074 / 0.537 / 0.000`，且每个刻度 `top` 递增）；
- 标题在条上方（右对齐到色标块右缘，可向左伸展两行），脚注写阶次/频率/
  退化说明；
- 与右下角 gizmo（92px + 14px 边距）留 ≥12px：1600×1000 实测条底到
  gizmo 上沿 **118px**；1200×800 实测 **46px**；1100×800 仍 ≥12px；
- 画布 resize 时 `viewport.js` 重算布局（否则变窄后仍停在旧位置压 gizmo）；
- 只用 DOM + inline style，没有新依赖。

单测：`packages/bio-plugin-struct/client/legend-layout.test.js`（10 项）覆盖
常见尺寸、1200 分界、窄窗口按 **windowWidth** 判定（1600px 窗口里的 1034px
画布不能误判成窄屏）、极小画布非负坐标、畸形输入（缺字段 / NaN / Infinity /
负数 / null）不抛异常。

> 为什么窄屏判定用 `windowWidth` 而不是画布宽：左右栏通高后，1600px 窗口的
> 画布只剩 ~1034px；若按画布宽判 `<1200`，正常桌面窗口会永远显示 120px 矮色标。

---

## ② 结果页拆分显示分组

`packages/bio-plugin-struct/client/view-commands.js` 导出组名常量，
`mode-commands.js` 复用 `RESULT_GROUP_DEFORMATION`：

| 分组 | 成员 id | order |
|---|---|---|
| **变形与模态** | `struct.result.deformation`、`struct.result.mode`、`struct.result.mode-order` | 10 / 11 / 12 |
| **内力** | `struct.result.moment-my`、`struct.result.moment-mz`、`struct.result.shear-y`、`struct.result.shear-z`、`struct.result.axial`、`struct.result.torsion` | 20–25 |
| **应力** | `struct.result.stress` | 30 |
| 输出（不变） | `struct.result.table`、`struct.result.report` | 40 / 41 |
| 工况（不变，跨包） | `struct.result.case` | 90（workbench 的 `CASE_COMMAND_ORDER`，未改） |

bio-ui 的组序 = **组内最小 order**（`ribbon.ts` 的 `orderedGroups`），所以
上表 order 段位直接决定可见顺序。每组之间沿用现有
`.bio-shell-ribbon-group { border-right: 1px solid var(--bio-ribbon-line) }`；
脚本逐组检查了 `borderRightWidth !== 0`（末组除外）。

1600px 不折行（真实页面实测）：

- 分组标签依次为 `变形与模态 / 内力 / 应力 / 输出 / 工况`；
- 每组按钮的 `top` 只有 **1 行**（`rows === 1`），没有折行；
- 功能区内容宽 1600px / 可用 1600px（未触发横向滚动）；
- 命令按钮保持 `size: 'small'`，gap 未改。

单测：`packages/bio-plugin-struct/client/result-groups.test.js`（3 项）断言
三个组名与成员 id 集合、组序严格递增、组内 order 递增且不跨组重复；
`view-commands.test.js` / `mode-commands.test.js` / `result-commands.test.js`
同步改到新分组与 order。

---

## ③ 滚动条样式跟随主题

`packages/bio-ui/src/styles.ts` 末尾新增全局规则（只用现有 CSS 变量）：

```css
.bio-root,
.bio-root * {
  scrollbar-width: thin;
  scrollbar-color: var(--bio-line) transparent;
}

::-webkit-scrollbar { width: 8px; height: 8px; }
::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb { background: var(--bio-line); border-radius: 3px; }
::-webkit-scrollbar-thumb:hover { background: var(--bio-muted); }

.bio-scroll-x { scrollbar-width: thin; scrollbar-color: var(--bio-line) transparent; }
.bio-scroll-x::-webkit-scrollbar { width: 8px; height: 8px; }
.bio-scroll-x::-webkit-scrollbar-track { background: transparent; }
.bio-scroll-x::-webkit-scrollbar-thumb { background: var(--bio-line); border-radius: 3px; }
.bio-scroll-x::-webkit-scrollbar-thumb:hover { background: var(--bio-muted); }
```

一个实测踩到的坑：`scrollbar-color` 是继承属性，但 **`scrollbar-width` 不是**
——只写 `.bio-root` 时子容器计算值仍是 `auto`（先写错过一版），所以必须
`.bio-root, .bio-root *`。脚本读取了左栏与底栏的计算样式：

- `.bio-tree-scroll`：`scrollbar-width: thin`，`scrollbar-color: rgb(38, 49, 61) transparent`；
- `.bio-table-content`：同上；轨道的 `transparent` 露出 `--bio-panel`；
- hover 提亮到 `--bio-muted`（`#7d8b9a`），圆角 3px，宽/高 8px。

单测：`packages/bio-ui/src/styles.test.ts`（4 项）断言生成的 CSS 里含
`::-webkit-scrollbar-thumb`、`::-webkit-scrollbar` 的 8px、`scrollbar-color`、
`.bio-scroll-x` 覆盖，并断言滚动条小节**只有现有 CSS 变量**（无 hex / rgb
字面量）。

---

## 验收截图（`docs/ui-mockups/real/`）

| # | 截图 | 内容 |
|---|---|---|
| 1 | [`p37-01-deformation-vertical-colorbar.png`](p37-01-deformation-vertical-colorbar.png) | 变形视图：右侧竖直色标，`1.074` 在上、`0.000` 在下，刻度在条右侧，不压右下角 gizmo |
| 2 | [`p37-02-result-groups-1600.png`](p37-02-result-groups-1600.png) | 结果页 1600px：`变形与模态 / 内力 / 应力 / 输出 / 工况` 五组，组间分界线可见，不折行 |
| 3a | [`p37-03a-tree-scrollbar.png`](p37-03a-tree-scrollbar.png) | 左栏模型树滚动条：深色细条（8px） |
| 3b | [`p37-03b-table-scrollbar.png`](p37-03b-table-scrollbar.png) | 底栏构件表滚动条：深色细条（纵 + 横） |
| 3c | [`p37-03c-scrollbar-zoom.png`](p37-03c-scrollbar-zoom.png) | 表格滚动条放大图（8px 在整图里约 1px，放大便于对照） |
| 4a | [`p37-04a-narrow-1200x800.png`](p37-04a-narrow-1200x800.png) | 1200×800：色标不越界、不压 gizmo、不重叠右栏 |
| 4b | [`p37-04b-narrow-1100x800.png`](p37-04b-narrow-1100x800.png) | 1100×800：`<1200px` 降级为 18×120，仍不越界 |

验收 5（控制台 0 错误）见 [`p37-console-errors.txt`](p37-console-errors.txt)：`[]`。

> 截图 3a/3b 的模型树先展开了全部组（真实 UI 点击），否则 5 个结点的树
> 不足以产生纵向溢出；这是为了"截到滚动条"，不是改数据。

---

## 验证命令与实际结果

```text
$ ./node_modules/.bin/tsc -b
EXIT 0

$ pnpm run typecheck
[check-joint-node-wording] 通过：扫描 85 个 UI 源文件，白名单放行 75 处有限元语义，无违规。
tsconfig.test.json 检查通过：19 个配置都 include 测试且 exclude 为空。
EXIT 0

$ node --test packages/bio-plugin-struct/client/*.test.js
tests 316  pass 316  fail 0

$ node --test packages/bio-ui/src/*.test.ts
tests 165  pass 165  fail 0

$ node --test packages/bio-plugin-struct-workbench/client/test/*.test.js
tests 455  pass 455  fail 0

$ node docs/ui-mockups/real/p37-acceptance.mjs
① 标题「位移 |u| (mm)」 条 20×164 @ (938, 239)；刻度 1.074 / 0.537 / 0.000；条底到 gizmo 118.0px
② 分组：变形与模态(3) · 内力(6) · 应力(1) · 输出(2) · 工况(1)；每组按钮均单行
③ 左栏/底栏 scrollbar-width=thin，scrollbar-color=rgb(38,49,61) transparent
④ 1200×800：条 20×164，右缘 558 / 画布宽 634，条底到 gizmo 46.0px
   1100×800：条 18×120（窄屏降级），不越界、不压 gizmo
⑤ 控制台 0 错误
```

## 有没有放宽断言 / 类型

- **没有**放宽 `tsconfig`、没有 `as any`、没有 `@ts-expect-error`、没有跳过测试；
- 改动的既有断言都是**需求本身改变了契约**（结果命令的 group/order、
  阶次下拉的 order），不是为了让失败变通过；
- `legend-layout.test.js` 对极小画布的要求是"坐标非负、有限、不抛异常"，
  没有把"必须 140px 高"放宽到任意值——常见尺寸仍严格断言 164px；
- 结果页分组测试断言的是**精确 id 集合**（`deepEqual` Set），不是"包含"。
