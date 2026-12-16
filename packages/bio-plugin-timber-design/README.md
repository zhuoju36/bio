# @building-in-one/bio-plugin-timber-design

木结构设计插件（GB 50005-2017《木结构设计标准》）。首版面向**框架构件**
（`kind === 'frame'`）的**矩形实木（方木）**单 part 截面，提供首选项、设计组、
构件覆盖项、用户触发的验算、结果对话框 / 报告 / D/C 云图和只读 AI 查询工具。

本插件是独立插件：不 import 钢结构 / 混凝土设计插件，也不修改基础文档；
设计参数保存在插件自有 sidecar（`<DATA_DIR>/timber-design/<guid>.json`）。

## 已实现的条文（第 5 章 + 第 4.3 节调整）

| 判据 | 条文 | 实现要点 |
|---|---|---|
| 轴心受拉 | 5.1.1 | `N/An ≤ ft`（首版按毛截面） |
| 轴心受压强度 | 5.1.2-1 | `N/An ≤ fc` |
| 轴心受压稳定 | 5.1.2-2 / 5.1.4 | `N/(φ·A0) ≤ fc`，强、弱轴各一条；φ 用表 5.1.4 的方木原木系数 |
| 受压长细比 | 4.3.17 | `λ ≤ [λ]`，按主要构件 120 / 一般构件 150 / 支撑 200 |
| 受弯强度 | 5.2.1-1 | `M/Wn ≤ fm` |
| 受弯侧向稳定 | 5.2.1-2 / 5.2.2 / 5.2.3 | `M/(φl·Wn) ≤ fm`；λB = √(le·h/b²)，λB ≤ 50；5.2.3 满足时 φl=1 |
| 受剪 | 5.2.4 | 矩形 τmax = 1.5V/(b·h) ≤ fv，Vy/Vz 分别验算 |
| 双向受弯 | 5.2.10-1 | `Mx/(Wnx·fmx) + My/(Wny·fmy) ≤ 1` |
| 拉弯 | 5.3.1 | 单向弯曲：`N/(An·ft) + M/(Wn·fm) ≤ 1` |
| 压弯强度 | 5.3.2-1 | `N/(An·fc) + (M0 + N·e0)/(Wn·fm) ≤ 1` |
| 压弯平面内稳定 | 5.3.2-2~5 | `N/(φ·φm·A0) ≤ fc`，φm=(1−k)²(1−k0) |
| 压弯平面外稳定 | 5.3.3 | `N/(φy·A0·fc) + (M/(φl·W·fm))² ≤ 1` |
| 挠度 | 5.2.9 / 表 4.3.15 | 仅 `category="characteristic"` 标准组合；由分析弯矩曲率积分求相对挠度 |

**强度与调整**：表 4.3.1-3（TC17/TC15/TC13/TC11，A/B 组）；材料
`design.ft0/fc0/fm/fv`（kPa）存在时按字段覆盖；按 4.3.2（短边 ≥150mm 的 10%
可选提高、湿材 E×0.9）、表 4.3.9-1（使用条件）、表 4.3.9-2（设计使用年限）
调整并逐项记录。地震组合按表 4.2.10 取 γRE（柱、梁 0.80；偏拉、受剪 0.85）。

## 首版范围与显式不适用项

- 只做 `kind === 'frame'`；矩形实木（方木）均匀单 part 截面（`rect`）；
  常截面、`beta = 0`。
- 以下整根跳过并给出原因：非 frame、组合截面（多 part）、非 rect 截面
  （圆/工/箱/T/槽/角/Z/polygon）、变截面（taper）、`beta ≠ 0`、非 timber 材料、
  未知强度等级、无有效材料/截面。
- 以下整根或逐组合显式跳过：双向压弯的 5.3.2/5.3.3（规范未给直接公式）；
  受弯长细比 λB > 50 且不满足 5.2.3；柱类构件的 5.2.9 挠度；缺少标准组合时的
  挠度；非标准组合的挠度不生成。
- 显式未实现（结果「体系/限制」与报告 `notes` 中列出）：连接与紧固件（第 6 章）、
  防火（第 10 章）、楼盖振动（附录 Q）、长期变形/蠕变、胶合木/CLT/规格材/进口
  结构材专项、非矩形截面、二阶效应、双向压弯、切口/局部承压（5.2.6–5.2.8）、
  扭转。
- 未采用的规范调整（显式不适用）：4.3.2-1 原木未切削 +15%；4.3.2-3 落叶松
  fm×0.9（树种未知；只对 E 乘湿材系数）；4.3.9-3~5 / 4.3.10 规格材、胶合木、
  进口结构材；4.3.20 刻痕加压防腐折减；4.3.13 横纹抗拉取 fv/3。
- 净截面：首版按毛截面（An=A、Wn=W）；有螺栓孔/齿槽/缺口时必须另行复核。
- 等效各向同性 E：弹性分析与挠度均用材料 `elastic.E`；稳定系数按规范
  Ek/fck、Ek/fmk 比值。若采用 B 组（如 TC13 B 的表列 E=9000 N/mm²，材料库
  默认 TC13 为 10000），请同步材料 E（插件不擅自改写材料）。
- 挠度：由分析弯矩曲率积分求**构件相对挠度**（端弦线为零），不含支座位移/
  整体侧移与长期蠕变；柱类构件不按受弯构件验算。

## 首选项默认值

| 字段 | 默认 | 依据 |
|---|---|---|
| `gradeGroup` | `A` | 与材料库 TC17/15/13/11 的 E 取值一致 |
| `serviceCondition` | `indoor` | 表 4.3.9-1 基准 1.0/1.0 |
| `workingLife` | `50` | 表 4.3.9-2 基准 1.0 |
| `moisture` | `air-dry` | 4.3.2-3 不折减 |
| `applySizeAdjustment` | `true` | 采用 4.3.2-2 的允许提高 |
| `memberCategory` | `main` | 表 4.3.17 从严取 120 |
| `deflectionCategory` | `floor-joist` | 表 4.3.15 的 l/250 |
| `defaultKx/Ky` | `1.0` | 两端铰接基准 |
| `defaultLeFactor` | `1.0` | 表 5.2.2-2 简支等端弯矩 |
| `defaultLateralBracing` | `none` | 仅 h/b ≤4 按 5.2.3-1 取 φl=1 |
| `defaultInitialEccentricityRatio` | `0.05` | 5.3.2 的规范缺省 e0/h |
| `dcLimit` | `1.0` | 规范承载力极限（可更严，不可更松） |
| `considerSeismic` | `true` | 表 4.2.10 |

## 界面与工作流

独立 Ribbon「木结构」：首选项、设计组、构件覆盖项、运行验算（仅用户点击触发）、
结果、D/C 云图、导出报告。结果对话框按需查询（`/api/timber/query`）：控制项 /
结果表 / D/C 统计 / 体系·限制；点击构件查看三层继承参数、内力、逐站判据、
计算流程图与构件级判据（标准组合挠度）。D/C 云图注册为通用结果云图 provider
（id `timber-utilization`）。

## 开发

```sh
pnpm --filter @building-in-one/bio-plugin-timber-design run build
pnpm --filter @building-in-one/bio-plugin-timber-design run typecheck
pnpm --filter @building-in-one/bio-plugin-timber-design run test
```

依赖工作区内的 `@building-in-one/bio-sdk` 与 `@building-in-one/bio-struct-analysis`。
本包不 import `bio-plugin-steel-design` / `bio-plugin-concrete-design`。

## 集成清单（由集成步骤完成，本包不修改）

1. 在 profile / bundle 清单中加入插件条目：`id: bio-plugin-timber-design`、
   `entry: @building-in-one/bio-plugin-timber-design`、`provides: ['timberDesign']`、
   `capabilities: ['struct.timber-design']`、`client: './client/index.js'`，并声明
   `requires: ['bio-plugin-struct-workbench']`（与钢/混凝土设计插件一致）。
2. 更新 lockfile（本包未修改根 `package.json` / lockfile / suite manifest）。
3. 如工具手册校验纳入本插件，更新 `docs/ai-tools` 的工具归属（本包提供
   `timber.*` 工具，无运行验算工具）。
