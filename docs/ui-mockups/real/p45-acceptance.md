# P45 界面验收证据（R4：功能区组名 + 视口图例长说明接进 i18n）

> 截图是**真实浏览器**（Playwright + 本机 Chromium）打开
> `examples/bio-demo-web`（端口 5305，分支 `feat-i18n-r4`）后逐条操作截下来的。
> 语言切换走设置抽屉里的真实下拉，不是直接改 `localStorage`。
> 复现命令见文末；`p45-verify.txt` 是本次运行的逐条记录，
> `p45-console-errors.txt` 是控制台错误原文（0 条 = 空文件）。

## 覆盖的验收项

| # | 验收 | 证据 |
|---|---|---|
| 1 | 切英文后功能区 **22 个组名全英文** | `p45-en-ribbon-*.png`（8 个选项卡逐一截图）+ 脚本断言（`p45-verify.txt`） |
| 2 | 图例长说明英文：`Deformed contour: 5 joints colored by \|u\| (0.000–1.074 mm, blue→green→yellow→red, auto range; amplification does not affect color)` | `p45-en-legend.png` + 脚本断言；色标标题 `Displacement \|u\| (mm)` |
| 3 | 切回中文全部恢复 | `p45-zh-restored.png` + 脚本断言（组名 / 图例 / 色标） |
| 4 | 连切 3 次语言：组数恒为 22、组内命令 id 归属不变 | 脚本把"每个选项卡第几组 + 组内命令 id"做签名，三次切换与中文基线逐字比对 |
| 5 | 控制台 0 错误 | `p45-console-errors.txt`（空文件） |

## 22 个组名实测清单（英文 / 中文）

| # | 选项卡 | 英文（实测） | 中文（实测） | 稳定组 id |
|---|---|---|---|---|
| 1 | file | File | 文件 | `file` |
| 2 | file | Import | 导入 | `import` |
| 3 | file | Export | 导出 | `export` |
| 4 | model | Members & Slabs | 构件与板 | `members` |
| 5 | model | Nodes & Supports | 节点与支座 | `nodes-supports` |
| 6 | model | Generate | 生成 | `generate` |
| 7 | define | Materials | 材料 | `material` |
| 8 | define | Sections | 截面 | `section` |
| 9 | define | Groups | 分组 | `groups` |
| 10 | define | Cases & Combinations | 工况与组合 | `cases-combos` |
| 11 | load | Load Definitions | 荷载定义 | `load-definition` |
| 12 | load | Apply | 施加 | `apply` |
| 13 | analysis | Solve | 求解 | `solve` |
| 14 | analysis | Check | 检查 | `check` |
| 15 | result | Deformation & Modes | 变形与模态 | `deformation` |
| 16 | result | Internal Forces | 内力 | `internal-force` |
| 17 | result | Stress | 应力 | `stress` |
| 18 | result | Output | 输出 | `output` |
| 19 | result | Cases | 工况 | `case` |
| 20 | view | Display | 显示 | `display` |
| 21 | view | View | 视图 | `view` |
| 22 | tools | External | 外部 | `external` |

## 图例英文原文（实测）

```
Deformed contour: 5 joints colored by |u| (0.000–1.074 mm, blue→green→yellow→red, auto range; amplification does not affect color)
Displacement |u| (mm)   // 色标标题
```

切回中文：

```
变形云图：5 个结点按 |u| 着色（0.000–1.074 mm，蓝→绿→黄→红，自适应范围，放大倍数不影响颜色）
位移 |u| (mm)
```

## 组数不变的断言（不是"看起来对"）

脚本读取整条功能区（8 个选项卡面板都在 DOM 里，隐藏的不等于不存在），
把每个组的显示名与组内 `button[data-command]` 一起取出来：

- 中文基线：22 组，组内命令 id 签名 = S；
- 切英文：22 组、英文名逐项等于清单、签名仍 = S；
- 切回中文：22 组、中文名逐项等于清单、签名仍 = S；
- 再切英文：22 组、签名仍 = S。

关键点：分组键是稳定 id（`RibbonCommand.group`），显示名是
`groupLabel: () => t(key)`。若仍按显示名分组，切语言后旧标题的一组会被拆成
"新标题一组 + 旧标题一组"；签名比对会立刻发现。

## 本轮改了什么（与验收对应）

- `bio-ui`：`RibbonCommand.group` 改为稳定 id，新增可选
  `groupLabel: string | (() => string)`；`orderedGroups()` 按 id 聚簇；
  `renderAll()` 登记分组节点，`refresh()` 就地改标题（不重建 DOM、不丢焦点）；
  `planned` 也支持函数，占位 tooltip 随语言更新。
- 插件：`struct` / `workbench` 的命令改为 `group: '<id>'` +
  `groupLabel: () => t('...group...')`；demo 骨架占位（板/墙/楼层分组/外部…）
  新增 `demo-skeleton` catalog，与真实插件共用同一套组 id。
- 视口：变形云图长说明、色标标题/退化说明/最大刻度、振型色标、应力标题
  全部走词条；`notes.results` 改存渲染函数，`subscribeLocale` 只重画
  `renderLegend()` + `renderNotes()`（不重建几何、不重新求解），dispose 退订。
- 顺带补上的漏翻：右栏段标题/面板下拉（`shell` 切语言重渲染槽位头，
  面板标题改 getter）、状态栏（宿主在 locale 变化时重算）、右键菜单（每次
  打开按 getter 重写）、demo 骨架占位按钮标题与 tooltip、工况/组合后缀、
  AI 助手常驻输入条（占位 / `/ 指令` / 能力 chip，新增 `ai` 词条命名空间）。

## 已知边界（如实列出，不是"已翻译"）

- **AI 助手的抽屉/对话/提案**里的长文案仍是中文：本轮只把常驻输入条（占位、
  `/ 指令`、能力 chip、选中数）接进 `ai` 词条；抽屉正文与提示词强耦合，
  需要单独一轮处理，不在本轮假装已翻译。
- **文档数据名不翻译**：`恒载样式 · Dead #10`、`风载样式`、`恒载 · Case`
  里的"恒载/风载/基本组合"是文档里的样式/工况名，按 p44 的既定口径保留原文。
- **隐藏的绘制对话框**（新建构件/支座，点画时才显示）仍是中文：它们不是本轮
  两块的范围，且 R3 已覆盖点画提示条/框选回执/右键菜单的可见文案。
- **结果区「整体平衡校核」分区的判定原因**仍是中文：`balance.js` 有约 25 条
  带插值的诊断（"「恒载」引用的荷载样式为空…"），需要把 problem 也改成
  `{key, params}` 才能整体翻译；它位于右栏结果段下方（当前截图不可见），
  作为下一轮 i18n 项列出，不在本轮假装已翻译。

## 复现

```bash
PORT=5305 FEMRS_MODULE=/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js \
  node examples/bio-demo-web/server.ts
BIO_DEMO_URL=http://127.0.0.1:5305/ node docs/ui-mockups/real/p45-acceptance.mjs
```

脚本失败会直接抛错；成功最后一行打印 `PASS`。
