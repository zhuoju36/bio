# P238 按曲线创建曲面 UI（S2）

> 状态：**完成（2026-11-30）**
> 关联：[p172-surfaces.md](p172-surfaces.md)、[p192-surface-edit-ui.md](p192-surface-edit-ui.md)、
> [p213-ribbon-tabs.md](p213-ribbon-tabs.md)。
> 验收：`docs/ui-mockups/real/p238-acceptance.mjs`（**91/91**）。

## 1. 交付范围

曲面 v4 已把「曲面 → 曲线引用」定成文档契约；本任务只做 **UI 主入口**，不改 schema：

- 曲面页「创建」组新增 6 条按曲线创建命令（选择当前曲线，不再进入点选模式）：
  `cad3d.surface.planar` / `.extrude` / `.revolve` / `.loft` / `.sweep` / `.patch`；
- 对话框 `data-geo-dialog="surface-planar|surface-extrude|surface-revolve|surface-loft|surface-sweep|surface-patch"`：
  参数 + 生成选项（`closed` / `solid` / 额外 JSON 先透传），非法输入内联报错；
- 一次 `POST /api/geo/objects` = 一条 undo；成功后选中新曲面；失败原文停留在表单；
- 改输入曲线后 `GET /api/geo/surface-spec` 立即给出新几何（不缓存 B-rep）；
- 旧点选建面命令（`cad3d.geo.*-surface`）保留兼容，移到「按点选创建」组；新命令排在它前面。

## 2. 选择口径（命令打开对话框后复核）

| 命令 | 选择 | 生成字段 |
|---|---|---|
| planar | 1 条闭合、共面、面积非退化的曲线 | `boundaries: [curve]` |
| extrude | 1 条闭合轮廓；方向向量 + 距离（>0） | `profile` / `vector` |
| revolve | 1 条闭合轮廓；轴 origin/direction + 角度 (0,360]° | `profile` / `axisOrigin` / `axisDirection` / `angle`（弧度） |
| loft | ≥2 条闭合截面，按选择顺序，顶点数一致 | `sections` |
| sweep | 1 条开放轨道 + 1 条闭合轮廓（顺序不限，按闭合性识别） | `rail` / `profile` |
| patch | 选 2–4 条边界，**创建需恰好 4 条**（v4 只支持四边） | `boundaries`（环顺序） |

- 选择顺序 = `geoSession.selectedIds` 顺序（视口 Ctrl/⌘ 加选保序），对话框明确显示
  「截面顺序 / 边界环顺序」；
- 对话框非模态：打开后仍可改选，提交时按**当前选择**复核；非法选择在表单内联说明、
  **零请求零写入**；
- 创建后 `surfaceSession` 按引用重建内核面，选中态与属性面板沿用既有行为。

## 3. 选项（options）与 schema 边界

- `extrude/revolve/loft/sweep/patch` 的 v4 定义有 `options`：对话框的 `closed` / `solid`
  复选框与「额外 JSON（扁平标量）」合并后原样透传，文档层不解释、surface-spec 透出；
- `planar-surface` 的 v4 定义**没有** `options` 字段（HTTP 白名单也不收），因此平面面
  对话框不显示生成选项；向 planar 传非空 options 会被 builder 显式拒绝；
- 内核目前没有 `closed` / `solid` 的语义，属于后续 capability；本任务不做"设了但没生效"的假承诺。

## 4. 验证

```
./node_modules/.bin/tsc -b
node --test packages/bio-plugin-cad3d/client/test/*.test.js   # 665+ tests
pnpm run typecheck
pnpm run check:styles
node docs/ui-mockups/real/p238-acceptance.mjs                 # 91/91
node docs/ui-mockups/real/p172-acceptance.mjs
node docs/ui-mockups/real/p209-acceptance.mjs
node docs/ui-mockups/real/p227-acceptance.mjs
node docs/ui-mockups/real/p232-acceptance.mjs
```

真机验收覆盖：6 条新命令与旧命令分组/顺序；六种曲面各建一个（引用、方向/距离、轴/角度、
截面/边界顺序、options 透传）；每条一条 undo + 创建后选中；撤销/重做；改曲线后
`surface-spec` 更新；非共面/开放/点数不一致/2 条 patch/非曲线等非法选择内联报错零写入；
零方向/零距离/坏 JSON 参数内联报错零写入；0 pageerror / 0 非预期 console error / 0 原生 dialog。

## 5. 已知偏差 / 后续

- **patch 的「2–4 条」**：任务描述要求可选 2–4 条；v4 schema 与内核仍只接受恰好 4 条，
  因此 UI 允许选 2–4 并在 2/3 条时内联报错（零写入），选满 4 条才创建；
- **planar 只支持单条外边界**：内核 planar 单环，带洞面继续用修剪曲面表达；
- 曲面页总数 126 → **132 条**（129 CAD + 3 宿主；新增 6 条按曲线创建）；
- `lower` 底栏（P235）未合入本分支，本任务未改底栏 shell / `app.js`。
