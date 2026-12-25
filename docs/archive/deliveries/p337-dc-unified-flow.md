# P337：D/C 统一 0–1 色阶 + 构件计算过程（内力表 / 验算流程图）

> 分支 `feat-p337`（基于 main `57b5a5c6`）。两项用户裁决：
>
> 1. D/C 云图 / 色条 / 统计图 / 表格统一 **0–1** 工程口径：0 绿、0.5 黄、
>    1 红；`D/C > 1` 只把**颜色**夹到红，数值仍显示真实 D/C（如 1.23）。
> 2. 钢/混凝土「构件计算过程」对话框增加**验算采用的内力表**与**完整验算
>    流程图**（完整分支 + 实际路径高亮）。
>
> 另增加第 5 项：流程图按**后端 detail 的完整 flow graph**（nodes/edges/
> conditions/provision + path/status）绘制，不画通用静态图。

## 1. D/C 统一色阶（基础 API）

所有色阶逻辑集中在 `packages/bio-plugin-struct/client/result-color.js`
（基础结构插件的公开客户端模块），钢/混凝土插件只引用、不各写一份：

| 导出 | 作用 |
|---|---|
| `UTILIZATION_PALETTE` / `UTILIZATION_DOMAIN` | `'utilization'` 与固定定义域 `{min:0,max:1}` |
| `utilizationColor(value)` | 0 绿 → 0.5 黄 → 1 红；`>1` 夹红、`<0` 夹绿、NaN 中性灰 |
| `utilizationTone(value)` | 表格/图表三态：`>=1` error（红）、`>=0.8` warn（黄）、其余 ok（绿）、非有限 muted |
| `utilizationTicks()` | `['0.0000','0.5000','1.0000']` |
| `resultColorColor(value,payload)` | `payload.palette === 'utilization'` 时走 D/C 色阶；否则保持通用蓝→绿→黄→红 |

payload 归一化新增 `palette` 字段（`utilization` / `null`），视口把它一路带到：

- 实体顶点色（`paintUtilization`）与线框顶点色（`wire.js`，统一调用
  `resultColorColor`）；
- 右缘色条渐变（`legend-layout.js` 的 `legendGradientCss`）与刻度文字
  （provider 的 `legend.ticks`）；
- 结果对话框 D/C 统计图/表格（`dcTone` 改为委托 `utilizationTone`）。

钢/混凝土 provider 改为 `min:0, max:1, palette:'utilization'`；真实最大
D/C 只写进色条脚注（"最大 D/C 0.8672"）与悬停/表格数值，**不再**决定色阶
上限。因此 0.35 的构件永远在中低段，不会被自适应拉伸成红色。

## 2. 计算过程：验算内力表

钢/混凝土 `openMemberDetailDialog` 把原「判据明细」改为三个页签：

| 页签 | 内容 |
|---|---|
| 验算流程图 | 完整流程 SVG + 节点概要 |
| 验算内力 | 该构件**各站×组合**用于验算的 N/Mx/My/Vy/Vz（钢另加 T） |
| 判据明细 | 原有逐站/组合/判据表 |

- 内力来自 `/api/*/detail` 返回的 `member.stations[].combinations[]`，不另做
  一次求解、不伪造；
- 列头随 UI 单位系统（`kN-m` / `N-mm` / `N-m` / `kN-mm`）换算，切换单位时
  `subscribeUnitSystem` 重绘；
- 控制站/控制组合行高亮（`td.is-governing`，用 `--bio-sel` token）；
- 没有站级内力时明确写"结果里没有该构件的站/组合内力数据（不伪造）"。
- 钢结构结果新增 `T`（扭矩）：首版无分布扭矩，按两端线性插值后随站结果返回；
  T 只用于计算过程展示，不参与首版 GB 50017 承载力判据。

## 3. 计算过程：完整验算流程图

数据由后端 detail 一次性给出（`SteelVerificationFlow` / `ConcreteVerificationFlow`）：

```ts
{
  combination, station, forces,       // 控制组合/站 + N/Mx/My/Vy/Vz(/T)
  nodes: [{
    id, kind,                         // input/forces/classification|role/check/control/conclusion
    label, condition, provision,      // 判定节点写清条件（λ≤150、D/C≤1、ρ≤ρmax…）+ 条文
    status,                           // pass/fail/skipped/not-run/not-applicable
    dc, reason, summary, active,      // active = 本次控制路径实际走过
  }],
  edges: [{ from, to, active }],      // 完整分支边；只有实际路径边高亮
  path: [nodeId, …],                  // 实际执行顺序（跳过/未走不在其中）
  note,
}
```

钢流程：设计输入 → 控制站/组合内力 → 截面分类闸门（S1–S4 放行 / S5 跳过）
→ 每条判据（强度、平面内/外稳定、宽厚比、长细比、构造、抗震构造…）→
控制 D/C → 结论。混凝土流程：设计输入 → 内力 → 梁/柱类型闸门 → 受弯/偏压/
轴压比/受剪/截面限制/配筋构造等判据 → 控制 D/C → 结论；不属于本构件类型的
分支也画出（`not-applicable` 灰显 + "该构件为梁，不执行柱验算分支"）。

前端 `packages/bio-plugin-struct/client/design-flow.js` 提供**通用布局 + SVG
渲染**（不引图表库）：4 列（输入/内力 → 判据 → 控制 → 结论）、正交折线边、
横向滚动容器、节点 `hover`（SVG `<title>`）/点击概要（条件、条文、D/C、
原因）。样式全部用 `--bio-*` token，深/浅色主题随平台。

同理，同一构件在其它组合/站执行过、但控制路径没走的判据作为 `not-run`
节点灰显并注明"不是验算失败"——既不隐藏，也不冒充已执行。

## 4. 测试与真机验收

Node 单测（0 失败）：

- `bio-plugin-struct/client/result-color.test.js`：0/0.5/1/1.2/NaN 颜色、
  ticks、palette、D/C 色阶不按数据范围拉伸、通用色阶不被污染；
- `bio-plugin-struct/client/design-flow.test.js`：4 列坐标、节点/边数、
  实际路径高亮、同列竖向边、文本折行与节点高度；
- `bio-plugin-steel-design/src/flow.test.ts`、`bio-plugin-concrete-design/src/flow.test.ts`：
  完整分支、条件/条文、跳过/未走/不适用原因、无控制项空态、T 内力；
- 钢/混凝土 client tests：provider 固定 0–1、表格/图表语义色阈值、单位换算
  相关纯函数。

真机验收：`docs/ui-mockups/real/p337-acceptance.mjs`（**138/138 PASS**，
日志 `p337-verify-log.txt`，截图 `p337-01/02`）。覆盖：

1. 钢/混凝土 provider `min/max/palette/ticks` + 三维云图 `range=0–1`、
   色条 1.0000/0.5000/0.0000、脚注真实最大 D/C；
2. 结果对话框 D/C 统计（散点/柱状/直方图）与表格统一绿/黄/红语义色；
3. 计算过程三个页签；SVG 节点数 = 后端 flow 节点数、高亮数 = path 长度、
   灰显 = 未走分支；条件/条文/点击概要；
4. 内力表控制行高亮、N/Mx/My/Vy/Vz/T 列、kN-m ⇄ N-mm 单位换算；
5. 无结果时 `detail.flow=null`（不伪造）、不存在的构件明确报错；
6. 0 pageerror / 0 console error。

回归（全部 PASS）：

| 回归 | 结果 |
|---|---|
| P326 真机（云图/色条/悬停/互斥/性能） | 91/91 PASS |
| P327 真机（混凝土设计，0.1.10 重跑） | 127/127 PASS |
| P331 真机（钢/混凝土三维 D/C 云图） | 80/80 PASS |
| P333 结果对话框/懒加载/计算过程（P296 验收 131/131；P333 正式验收 `p333-acceptance.mjs`） | 104/104 PASS |

`pnpm run build`、`pnpm run typecheck`、`pnpm run check:styles` 均 0 失败。

## 5. 已知限制（如实记录）

- D/C 表格/散点/柱状是**离散语义色**（绿/黄/红），云图是连续色阶；两者共用
  同一阈值口径（`>=1` 红、`>=0.8` 黄），但表格无法逐像素插值。
- 流程图节点位置按 4 列自动布局，不提供用户拖拽/缩放；画布窄时横向滚动。
- 混凝土"不适用分支"按梁/柱两类模板灰显；若以后新增构件类型需要同步模板。
- 钢 T（扭矩）只展示，不参与首版承载力判据（首版无扭转验算、无分布扭矩）。
- 流程图节点概要为文本，暂不反向联动高亮内力/判据表行（页签切换代替）。
