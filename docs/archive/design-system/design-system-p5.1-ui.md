# P5.1 UI：体块的模型树 / 属性 / 表格 / 实体应力

> **历史记录（v6 口径）**：本文的 `vertices` / `points` / `member-vertices-*` 是
> P5.1 UI 交付时的 v6 字段；v7 起体块几何是 `joints`（ADR-0056）。呈现层结构仍有效。

> 范围：结构工作台（`packages/bio-plugin-struct-workbench/client`）与演示 web
> （`examples/bio-demo-web`）的**只读呈现层**。数据层（IR / 派生 / 校验 /
> 求解 / `solidStresses`）已由 P5.1 合并（main `6928737`），本轮只做“让它
> 在界面上如实可见”，不扩展文档 schema、不改派生规则。
>
> ADR：[ADR-0030 实体单元](../../adr/0030-solid-elements.md)（§D4 共结点铰接、
> §D5–D7 适配层与应力恢复）。

## 一、范围

| 做 | 不做（边界写死） |
|---|---|
| 体块在模型树独立分组，行上写 `hex8` / `tet4` + 顶点数 | 体块**创建 / 顶点编辑入口**（点画只造一维构件；创建与 DXF 导入归 P6 / P5.1b） |
| 属性面板显示材料 / 单元类型 / 顶点数 / 截面不适用 / 铰接 / P5.2 边界 | 应力云图、等值面、结点平均（P5.2） |
| 顶点坐标只读、按文档顺序展示（折叠区） | 顶点坐标编辑（需要 update API 扩展 `vertices`，归 P5.1b） |
| 构件表补「单元 / 顶点」列，体块 L 显示 — | 组合应力叠加（组合结果不叠加应力） |
| 结果表新增「实体应力」：每单元 max von Mises + 6 分量（Pa） | 体块的荷载入口（节点荷载入口仍只对框架 / 面开放；载入文档里的体块平动节点荷载仍会求解） |
| `solid-*` / `member-vertices-*` 诊断码在属性 / 校验表里可读 | 新的分析类型（P5.1 实体只支持线性静力 / 模态） |

## 二、前后对比

### 1. 模型树

| 之前 | 之后 |
|---|---|
| 体块行只显示「体块 #N」 | 行上写「hex8 · 8 顶点」/「tet4 · 4 顶点」；点数不是 4 / 8 时写「顶点数 N（应为 4 或 8）」 |
| 「未实现（等 P5）」占位 | 占位词条与断言它的测试已删除；体块独立分组保留 |
| 体块行挂「截面：未指定」徽标 | 体块不显示截面徽标（截面不适用是属性面板的事，不占窄列） |
| 缺 `points` 的体块在结点 / 支座 / 荷载目标里“没有端点” | 统一走 `memberAnchorPoints` 回退（`vertices[0]` / `vertices[last]`），缺 `points` 不崩 |

树行标签由 `memberLabel`（体块 = 「体块 #N」）+ `detail`（单元类型 / 顶点数）
组成；体块的全部 `vertices` 进入“节点”组的结点合并（与派生 IR 同一口径）。

### 2. 属性面板

| 之前 | 之后 |
|---|---|
| 「实现状态：未实现（等 P5）」占位行 | 删除；改为「单元类型 / 顶点数」高频行 |
| 截面显示「未指定」 | 「截面：不适用（体块无截面）」 |
| 无法从界面知道怎么连接 | 「与框架共结点按**铰接**连接：实体没有转动自由度，框架转角不会传给体块，不能按刚接假定」 |
| 没有能力边界 | 「P5.2：面压力 / 温度 / 几何非线性暂不支持；应力云图 / 等值面 / 结点平均未提供」 |
| 顶点坐标不可见 | 只读、按文档顺序，收进「更多属性」折叠区（8 点不挤占 240px 分区体） |
| 体块派生错误靠 `derivationError` 字符串“投射”到属性 | 从 `documentIssues` + `warnings` 按构件筛出诊断：`code · 人话名` + 服务端原文逐字；未知码回退原始 code |

材料编辑仍沿用既有入口（`materialId` 在 update 白名单内，编辑在「定义 →
材料」对话框）；本轮不新增属性内编辑。

### 3. 构件表 / 实体应力

| 之前 | 之后 |
|---|---|
| 构件表只有编号 / 类型 / 截面 / 材料 / β / L / 状态 | 增加「单元 / 顶点」：体块 `hex8 · 8` / `tet4 · 4`，其它 `—` |
| 体块 L 可能被算成两个对角顶点的距离 | 体块 L 恒为 `—`（对角线不是杆长） |
| 结果表只有概览 / 7 个端力分量 | 有 `solidStresses` 时追加「实体应力」分量 |
| — | 每单元一行：工况 / 单元 / 类型 / `max σ_vM` / `σxx` / `σyy` / `σzz` / `τxy` / `τyz` / `τzx`（表头写 Pa） |
| — | 组合结果不叠加应力：应力表不列组合行，note 与空态写明原因；总览在体块模型没有应力时也补一句 |

数值口径：Pa、拉为正；`maxVonMises` 取全部积分点与重心的最大值；6 个分量取
`centroid`（参数原点）代表值；显示 3 位有效数字（Pa 量级自动科学计数法），
非零残差按既有阈值归零。P5.1 **不做**结点平均 / 等值面。

### 4. 数据通道（演示层）

`solidStresses` 只在**单工况线性静力**结果里出现。演示 web 的两条通道
（`POST /api/solve` 与 `GET /api/struct/state` 的快照）共用
`examples/bio-demo-web/src/solid-stress.ts` 的序列化器：缺省时整个键不出现，
不补空数组 / 空对象——“没算应力”不会被显示成“应力为零”。

### 5. 诊断码

`packages/bio-plugin-struct-workbench/client/solid-diagnostics.js` 统一：

- 前缀识别：`solid-*` / `member-vertices-*`；
- 已知码 → `workbench.issue.code.<code>` 人话名（中英成对），未知码回退原始 code；
- 归属：文档校验问题用 `subject`，派生 warning 用 `member`；模型级
  `solid-rotational-dof-auto-constrained` / `solid-frame-connection-hinged`
  对选中的体块始终可见；
- 校验问题表的 code 列保留机器可读原文，`title` 补人话名 + 服务端原因；
- 点问题行会把画布 / 属性面板带到对应体块（`issueTarget` 识别 `solid-`）。

## 三、验收结果

命令（仓库根，`main` = `6928737`）：

```
pnpm run build
pnpm test          # 2995 / 289 / 893 / 646（main：2995 / 289 / 873 / 643）
pnpm run typecheck
pnpm run check:styles   # 新增违规 0，基线未放宽
node docs/ui-mockups/real/p110-acceptance.mjs
```

- `pnpm test`：包 src 2995、包 test 289、工作台 client 893（+20）、demo 646（+3），全绿；
- `pnpm run typecheck`：通过（含 `check-joint-node-wording` 的体块派生结点白名单）；
- `pnpm run check:styles`：新增违规 **0**，基线 `266 文件 / 442 color / 228 inlineStyle` 未变；
- i18n 覆盖率：**66.8%**（main 66.4%，未下降；新增词条中英成对）；
- **p110 真机验收：79 / 79 PASS，控制台 0 非预期 error**。

p110 夹具是一份真实可求解的混合模型（`StructModelStore` 生成 v5 文档）：

- 2 个 `hex8`（相邻共享一个面）+ 1 个 `tet4`（坐在 hex8 顶面，3 点共结点）；
- 1 根与体块不共结点的框架悬臂（混合模型）；
- 体块 `points` 全部省略；框架 #4 额外带 `vertices`（触发
  `member-vertices-ignored` warning，用来验诊断码可读）；
- 3 个不共线结点固定（支座锚点走 `memberAnchorPoints` 回退）；
- 3 条平动节点荷载 + 1 条 `linear-add` 组合；
- 真 femrs 求解：恒载结果含 3 个体单元的 `solidStresses`（hex8 ×2、tet4 ×1）。

验收项覆盖：树（分组 / 行标签 / 计数 / 缺 points）、属性（材料 / 单元类型 /
顶点数 / 截面 / 铰接 / P5.2 / 顶点折叠 / 诊断）、构件表（类型 / 单元列 / 材料 /
L）、实体应力表（分量 / 单位 / 组合不叠加）、校验问题表（`member-vertices-*`）、
控制台与网络错误。

## 四、截图索引

| 文件 | 内容 |
|---|---|
| [`p110-01-tree-property.png`](ui-mockups/real/p110-01-tree-property.png) | 体块模型树行（`hex8 · 8 顶点`）+ 体块 #1 属性（`hex8` / 8 顶点 / 截面不适用 / 铰接 / P5.2 / 诊断） |
| [`p110-02-member-table.png`](ui-mockups/real/p110-02-member-table.png) | 构件表：体块类型 + 单元 / 顶点列 + 材料，体块 L = — |
| [`p110-03-solid-stress.png`](ui-mockups/real/p110-03-solid-stress.png) | 实体应力结果视图：max σ_vM + 6 分量（Pa），组合不叠加原因 |
| [`p110-04-issues.png`](ui-mockups/real/p110-04-issues.png) | 校验问题表：`member-vertices-ignored` 原文 + 人话名 |
| [`p110-05-tet4-property.png`](ui-mockups/real/p110-05-tet4-property.png) | tet4 体块属性（4 顶点）与同一套铰接 / 边界文案 |

验收脚本与日志：
[`p110-acceptance.mjs`](../../ui-mockups/real/p110-acceptance.mjs)、
[`p110-verify-log.txt`](../../ui-mockups/real/p110-verify-log.txt)。

## 五、与 P5.2 的边界

P5.2（体块后处理）才会提供：

- 应力云图 / 等值面 / 结点平均；
- 面压力、温度、几何非线性、材料非线性；
- 组合应力叠加；
- 体块与框架的刚性连接（当前共结点 = 铰接，UI 已明确写出）。

P5.1b / P6 才会提供：体块创建、DXF 导入、顶点坐标编辑（需要 update API 扩展
`vertices`）、体块荷载输入入口。

在这些落地之前，界面**显式**说明“暂不支持 / 归哪一轮”，不做静默降级，
也不把缺省字段显示成零。
