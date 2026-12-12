# `@building-in-one/bio-plugin-metrics`

建筑方案经济技术指标实时核算插件（[ADR-0067](../../docs/adr/0067-arch-scheme-metrics.md)
**M0：纯核算引擎与单测**）。

M0 只交付**零 DOM / 零 three / 零 fetch 的纯函数内核**与解析对照单测：建筑基底
投影并集（正交精确 / 非正交降级）、分层面积与计容、FAR / 建筑密度 / 限高汇总、
以及展示格式化。Ribbon、面板、AI 工具、快照与导出都是 M1/M2 的事，本包 M0
**不装配**到任何 profile / addon，也**不新增 AI 工具**（`check:ai-tools` 保持
290 工具 / 18 主题）。

## 装到哪（M1 再做）

计划**只**通过官方 addon 叠加到 `arch-scheme`；`modeling`、`cad-only`、`struct`、
`bim` 都不装。M0 没有 `examples/bio-demo-web/src/profiles.ts` 改动，也没有
`bundle.json`。

## 提供什么（M0）

| 模块 | 内容 |
|---|---|
| `client/metrics/footprint-union.js` | 基底投影并集：正交多边形**精确**并集（坐标压缩 + 扫描）、非正交**网格采样**降级、`polygonArea2d` / `isRectilinear` / `polygonsOverlap` |
| `client/metrics/floor-area.js` | 单建筑分层面积、计容系数、架空层不计容、层高估算降级 |
| `client/metrics/metrics-engine.js` | 汇总、分业态、FAR / 密度 / 限高与超限 warnings、口径字段 |
| `client/metrics/format.js` | `formatArea` / `formatFar` / `formatPercent` / `formatHeight`（`null` → `—`） |
| `client/metrics/index.js` | 上述公开 API 的唯一入口（M1 只 import 它） |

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

## 已知限制（M0 未做）

- **无** Ribbon 页签、指标面板、KPI 状态灯、超限高亮；
- **无** `metrics.*` AI 工具（工具面不变）；
- **无** profile / addon 装配（M1）；
- **无** 指标快照比选、CSV / Markdown / HTML 导出（M2）；
- **未** 连接 `bio-plugin-arch-mass`（ADR-0066 尚未实现）：M0 只能消费调用方
  传入的逐层面积；没有逐层数据时如实走 `estimated` 降级口径；
- 非正交轮廓的并集是采样估算，且 `polygonsOverlap` 对非正交输入不做精确判定；
- 不校验多边形自交；M0 假定输入轮廓来自已校验的体块 / 红线；
- 未做真机验收（M0 没有 UI）。

## 门禁

```bash
pnpm run build       # tsc -b，含本包
pnpm run typecheck   # 含 packages/bio-plugin-metrics/tsconfig.test.json
pnpm run test        # node --test，含 client/test/*.test.js
pnpm run check:ai-tools  # 保持 290 工具 / 18 主题（M0 不加工具）
```
