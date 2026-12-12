# `@building-in-one/bio-plugin-metrics`

建筑方案经济技术指标实时核算插件（[ADR-0067](../../docs/adr/0067-arch-scheme-metrics.md)）。

| 里程碑 | 交付 | 状态 |
|---|---|---|
| **M0** | 零 DOM / 零 three / 零 fetch 的纯函数内核：基底投影并集（正交精确 / 非正交降级）、分层面积与计容、FAR / 建筑密度 / 限高汇总、展示格式化 | 已完成 |
| **M1** | 「指标」Ribbon 页签（`order: 93`）、三条命令、实时 KPI 看板面板、`sceneMesh` + `site.context.v1` 300 ms 节流重算、`window.__bioMetrics` 验收钩子 | 本文档 |
| **M2** | 会话内指标快照（localStorage，上限 10）、对比表、Markdown / CSV / HTML 导出（Blob 下载 + AI 工具只回文本）、五条 `metrics.*` AI 工具 | 已完成 |

M0 的引擎**不装配**；M1/M2 只通过官方 addon 叠加到 `arch-scheme`
（`@building-in-one/bio-bundle-addon-metrics`），`modeling` / `cad-only` /
`struct` / `bim` 都不装。M2 新增五条 `metrics.*` AI 工具，`check:ai-tools`
因此从 290 工具 / 18 主题变为 **295 工具 / 19 主题**（新增 `metrics-analysis` 主题）。

## 提供什么（M0）

| 模块 | 内容 |
|---|---|
| `client/metrics/footprint-union.js` | 基底投影并集：正交多边形**精确**并集（坐标压缩 + 扫描）、非正交**网格采样**降级、`polygonArea2d` / `isRectilinear` / `polygonsOverlap` |
| `client/metrics/floor-area.js` | 单建筑分层面积、计容系数、架空层不计容、层高估算降级 |
| `client/metrics/metrics-engine.js` | 汇总、分业态、FAR / 密度 / 限高与超限 warnings、口径字段 |
| `client/metrics/format.js` | `formatArea` / `formatFar` / `formatPercent` / `formatHeight`（`null` → `—`） |
| `client/metrics/index.js` | 上述公开 API 的唯一入口（M1 只 import 它） |
| `client/metrics-input.js` | M1 采集器：`sceneMesh()` → 建筑输入（AABB 矩形 / 高度 / 跳过 warning）、`SiteContext` → `site` 输入 |
| `client/metrics-live.js` | M1 实时控制器：300 ms 节流合并、状态快照、订阅生命周期 |
| `client/metrics-dashboard.js` | M1/M2 看板面板：KPI / 分业态 / 约束与超限 / 快照比选 / 导出 / 口径脚注 / `data-role` 钩子 |
| `client/metrics-snapshots.js` | M2 会话内快照存储：localStorage（可注入）、上限 10、失败不静默、坏 JSON 恢复并给 reason |
| `client/metrics-report.js` | M2 纯函数报表：Markdown / CSV / HTML、`compareMetrics`、文件名（城市 + 日期） |
| `client/metrics-download.js` | M2 浏览器下载：`Blob` + `<a download>`，无 DOM/Blob 时给可读原因（CSV 加 UTF-8 BOM） |
| `client/tools.js` | M2 五条 `metrics.*` AI 客户端工具（口径写在描述里） |
| `client/metrics-styles.js` | 看板样式（全部 `var(--bio-*)` token） |
| `client/index.js` | M1 装配：Ribbon 页签 / 三条命令 / 面板 / `window.__bioMetrics` |

输入长度一律 **mm**、面积 **mm²**；引擎输出面积 **m²**（`mm² / 1e6`），结果带
`lengthUnit: 'mm'` / `areaUnit: 'm2'` 口径字段。

## 两级保真（ADR-0067 §2：不伪造精确度）

### 基底投影并集

| 输入 | `method` | `exact` | 面积 |
|---|---|---|---|
| 全部为**正交多边形**（每条边平行 X 或 Y） | `rectilinear-sweep` | `true` | 精确并集 |
| 只要有一个非正交多边形 | `grid-sampling` | `false` | 网格采样估算 |

- **正交精确算法**：所有顶点 Y 坐标压缩成条带；条带中线与各多边形的边求交、
  交点排序后两两配对得到 X 区间，再合并区间求宽度。条带 O(n)、每条带 O(n)，
  总 **O(n²)**（n 为总顶点数，ADR 口径 n < 200）。
- **非正交降级**：按包围盒 `resolution × resolution`（默认 **200 × 200**，
  `options.resolution` 可指定）网格，单元格中心做奇偶射线法；结果**永远**
  `exact:false` 并回传实际 `resolution`。
- 裙房内落塔楼、多单体重叠都只算一次；共边相邻不重复也不漏算。
- 退化输入（< 3 点、非有限坐标、去重后不足 3 点、面积 0）→ `{ ok:false, reason }`，
  reason 带基底 id；空输入 → `{ ok:true, exact:true, area:0 }`。
- `polygonsOverlap(a, b)`：AABB 粗测后，正交多边形用并集面积差精确判定（能区分
  "AABB 相交但内部不相交"的互补 L 形）；非正交输入退回保守粗判（共边相邻会
  判为相交），M0 只承诺正交精确性。

### 分层面积与计容

```text
grossArea   = Σ 全部层的 area                       ← 总建筑面积
countedArea = Σ (area × grossFactor)  仅 counted≠false ← 计容建筑面积
```

- `grossFactor` 缺省 **1.0**；`counted:false`（架空层 / 避难层）面积**计入总建面
  但不计容**，`grossFactor` 不再参与；
- 有 `floors` → `method:'sliced'`、`estimated:false`；
- 无 `floors` → 层数 `max(1, round(height / referenceFloorHeight))`（默认
  **3000 mm**），每层面积 = 基底面积，`method:'estimated'`、`estimated:true`，
  结果带"估算值"文案；
- `height` 必须有限正数；`footprint` 存在但退化 → 拒绝；`floors` 某层缺
  `area` → 拒绝（**不拿基底面积冒充切片面积**）；`floors` 与 `footprint` 都没有
  → 拒绝（不猜）；
- 有逐层面积但没有 `footprint` 是允许的：`baseArea:null`，建筑密度不可用。

### 场地约束（`bio-plugin-site` 只读消费）

```text
FAR     = totals.countedArea / netArea(m²)
建筑密度  = totals.baseArea   / netArea(m²)
maxHeight = max(各建筑 height)（引擎内保留 mm，另给 maxHeightM）
```

- `netArea` 输入 mm²（来自 `SiteContext.siteBoundary.netArea`），本包**不 import**
  `bio-plugin-site`；
- 无 `site` / `site.netArea` → `far:null`、`density:null`、`status:'unbound'`，
  **不编造默认用地面积**；
- 限值缺失时对应 `farOverLimit` / `densityOverLimit` / `heightOverLimit` 为
  `null`（不适用），不是 `false`；正好等于限值不算超限；
- 超限各写一条可读 warning；`constraints.maxHeight` 与建筑高度都按 **mm** 比较。

### 展示格式

| 函数 | 输出 | `null` |
|---|---|---|
| `formatArea(12000)` | `12000.0 m²` | `—` |
| `formatFar(2.6)` | `2.60` | `—` |
| `formatPercent(0.6)` | `60.0%` | `—` |
| `formatHeight(54)` | `54.0 m` | `—` |

`null` / `undefined` / 非有限数一律 `—`，**不写 0**：报表必须能区分"未绑定红线"
与"指标真的是 0"。

## 公开 API

```js
import {
  unionFootprints,   // → { ok, exact, area, method, resolution? } | { ok:false, reason }
  polygonArea2d,
  isRectilinear,
  polygonsOverlap,
  computeBuildingAreas, // → { ok, building } | { ok:false, reason }
  computeMetrics,       // → { ok, buildings, totals, byUseType, site, methods, warnings, ... }
  formatArea, formatFar, formatPercent, formatHeight,
} from '@building-in-one/bio-plugin-metrics/metrics'
```

`computeMetrics({ buildings, site?, referenceFloorHeight? })` 的关键输出：

```js
{
  ok: true,
  buildings: [{ id, name, useType, height, heightM, floorCount,
                grossArea, countedArea, baseArea, estimated, method, lengthUnit }],
  totals: { grossArea, countedArea, baseArea, baseAreaComplete,
            buildingCount, maxHeight, maxHeightM },
  byUseType: [{ useType, grossArea, countedArea, share }],
  site: { netArea, netAreaMm2, constraints, far, density,
          farOverLimit, densityOverLimit, heightOverLimit, status },
  methods: { footprintUnion, hasEstimated, exact },
  warnings: string[],
  referenceFloorHeight, lengthUnit: 'mm', areaUnit: 'm2'
}
```

- `totals.baseArea` 是**全部建筑 footprint 的并集**（跨单体重叠去重），不是各
  单体 `baseArea` 的简单相加；
- `methods.exact` 只有在"基底并集正交精确 + 无估算建筑 + 基底完整"时才为 `true`；
- 任一非法建筑 → 整单 `{ ok:false, reason }`，reason 带建筑 id，不静默丢弃。

## M1：Ribbon / 实时 KPI 看板 / 节流重算

| 贡献 | 内容 |
|---|---|
| Ribbon 页签 | `metrics`「指标」，`order: 93`（场地 92 之后、日照 95 之前） |
| 命令 | `metrics.dashboard`（打开看板）/ `metrics.recompute`（立即重算，标题带 `FAR 2.60`）/ `metrics.export`（真正导出 Markdown 指标表；无 DOM/Blob 时给可读原因，不发假文件） |
| 面板 | `bio-plugin-metrics.dashboard`（右栏 `analysis` 段）：汇总 / 分业态 / 约束与超限 / 口径脚注 |
| 实时输入 | `api.viewport.onSceneMeshChange` + `api.services('site.context.v1')` |
| 验收钩子 | `window.__bioMetrics = { state, lastResult, recompute, exportReport, snapshots, toolNames }`（卸载摘除） |

### 输入采集口径（`client/metrics-input.js`）

```text
每个 sceneMesh body（世界坐标三角网格）
  → 顶点 XY 轴对齐包围盒（AABB）→ 4 点矩形        ← 基底（估算！）
  → maxZ - minZ（mm）                            ← 高度（精确）
  → useType = '未分类'                            ← 不猜业态
```

- **退化/零面积 body 跳过并记 warning**：`positions` 缺失/长度非法、非有限坐标、
  XY 包围盒面积为 0、`maxZ - minZ ≤ 0`；
- 单位：快照 `lengthUnit` 为 `mm` / `m`（换算成 mm），其它单位拒绝（不猜比例尺）；
- 场地：`siteBoundary.netArea`（mm²）+ `constraints.maxFar / maxDensity / maxHeight`
  原样交给引擎；没有服务或没有 `netArea` → `site` 不传，引擎给 `unbound`；
- 面板脚注**必须**写"建筑轮廓取自包围盒（估算）"与"净用地来源：场地/未绑定"，
  并原样展示引擎的 `methods.exact`（M1 恒为 `false`，因为面积走 `estimated`）。

### 节流（`client/metrics-live.js`）

- 任一输入变化 → 开一个 **300 ms** 窗口，尾沿执行**一次**合并重算；
  窗口内的后续变化只合并（不叠加定时器、不排队第二次）；
- 重算读取执行那一刻的最新快照，所以"拖体块"只得到一次跟手结果；
- 「立即重算」命令**立即**执行并取消 pending（不重复算两次）；
- ADR M1 验收"1 秒内刷新"远宽于 300 ms，单测用真实计时钉住（实测约 300 ms）；
- **面板关闭** (`deactivate`) 取消 pending + 退订两个来源；**插件卸载**
  (`dispose`) 之后任何变化都不再重算。

### 不显示 0 假值

`api.viewport` 缺失 / `sceneMesh()` 为 `null` / `meshes` 为空 / 全部 body 退化 →
状态分别为 `no-viewport` / `no-mesh`，**`result` 为 null**，面板数值格一律 `—`
并给出可读原因；只有至少一个建筑算成功才进入 `ready`。未绑定用地时 FAR/密度是
`—`（灰灯"未绑定用地红线"），不是 `0.00`。

### 稳定钩子

`data-role`：`metrics-summary`、`metrics-far`、`metrics-density`、`metrics-status`、
`metrics-by-use`、`metrics-warnings`、`metrics-source-note`（另有
`metrics-gross` / `metrics-counted` / `metrics-base` / `metrics-max-height` /
`metrics-building-count` / `metrics-notice` / `metrics-limit-*`）。

## M2：快照比选 / 报表导出 / AI 工具

### 会话内快照（`client/metrics-snapshots.js`）

| 项 | 口径 |
|---|---|
| 存哪 | `localStorage`（默认键 `bio.metrics.snapshots.v1`），storage 可注入（测试用内存） |
| 存什么 | `{id, takenAt, label, metrics:{totals, site, byUseType}, source}`：**只有数字**，没有网格/几何 |
| 上限 | 10 个，超出丢最旧，`save()` 的 `evicted` 说明丢了哪个 id |
| 不写文档 | 不写 `ArchDocument`、不进撤销栈；换浏览器/清缓存即丢 |
| 失败 | storage 不可用 / 额度满 / 坏 JSON → `{ok:false, reason}` 或 `status().loadError`，不静默 |
| 对比 | `compareMetrics(current, snapshot)`：差值 = 当前 − 快照；任一侧缺值是 `null`，渲染写 `—` |

### 三种报表

| 格式 | 关键内容 |
|---|---|
| Markdown | 项目/城市/口径（AABB 或精确、净用地来源）、汇总、分业态、限值达成、对比表、快照清单、免责声明 |
| CSV | 表头 `metric,value,unit,limit,status`；总量 + 分业态行；RFC 4180 转义（逗号/引号/换行）；缺失值空单元格 + `not-set`/`unbound` |
| HTML | 自包含（内联 CSS、无外链资源）、系统色、含免责声明「计算摘要，不替代报建/审查」 |

导出内容与屏幕**同一份** `live.getState().result`（不重算）；文件名形如
`经济技术指标-上海市-20261213.md`。面板用 `Blob` 下载；AI 工具
`metrics.export_report` 只回文本、**不写服务器文件**。

### 五条 `metrics.*` 工具

| 工具 | impact | 说明 |
|---|---|---|
| `metrics.get_kpis` | `read` | 总量 / 净用地 / FAR / 密度 / 限高 / 达标状态 + 口径 + 分业态 + 限值余量 |
| `metrics.diagnose_over_limit` | `read` | 逐项超限诊断（当前值 / 限值 / 超出量 / 原因提示）；未超限明确说「未超限」 |
| `metrics.save_snapshot` | `reversible` | 存会话快照（不写文档、不进 undo），返回 id 与摘要 |
| `metrics.compare_snapshots` | `read` | `{a?, b?}`（id 或 `current`）→ 差异表；找不到 id 返回 `{ok:false,error}` |
| `metrics.export_report` | `read` | `{format:'markdown'|'csv'|'html', snapshotId?}` → 文本 + 文件名（不落盘） |

工具描述写明三条口径：**基底是 AABB 估算**、**净用地来自 `site.context.v1`**、
**超限判定 `当前值 > 限值`（等于限值算达标）**。

## 已知限制（M2 之后）

- **基底是包围盒估算**：旋转/异形体块会被 AABB 放大（密度可能偏高）；没有接
  `bio-plugin-arch-mass`（ADR-0066）的逐层精确切片，也没有真实轮廓提取；
- **快照只在浏览器本地**：不写文档、不同步，换浏览器/清缓存即丢；上限 10 个；
- **业态一律「未分类」**：sceneMesh 没有业态语义，不推断；
- 场地服务只在发布/撤销时推送；外部直接改文档不经过服务，不会自动刷新（与
  `bio-plugin-site` 的 M2 联动口径一致）；
- 非正交轮廓的并集是采样估算（M1 的 AABB 矩形恒正交，所以实际走精确并集）；
- 未做真机（浏览器）验收：本轮以 `pnpm run test` 的装配/面板/节流测试为准。

## 门禁

```bash
pnpm run build       # tsc -b，含本包
pnpm run typecheck   # 含 packages/bio-plugin-metrics/tsconfig.test.json
pnpm run test        # node --test，含 client/test/*.test.js
pnpm run check:ai-tools  # 301 工具 / 20 主题（M2 新增 metrics-analysis；arch-mass M2 后又新增 arch_mass.* 六条）
```
