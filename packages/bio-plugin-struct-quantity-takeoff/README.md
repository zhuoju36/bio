# @building-in-one/bio-plugin-struct-quantity-takeoff

结构工程量统计默认内置插件（ADR-0105）。按用户选择的通用编组，从当前结构项目文档只读派生构件的**内/外表面积、体积、重量与质量**；不写回文档、不新增 schema、不要求求解。

## 服务端

- `src/material-core.ts`：内置的材料体积 / 质量只读派生核心（原 ADR-0086 能力并入，由本插件独立拥有）；按截面 part 统计体积与质量，并把缺截面 / 材料 / 重度 / 非法几何转成结构化 `skipped`。
- `src/quantity.ts`：唯一的工程量派生服务。聚合材料派生的体积、质量与未统计项，并新增按组筛选、逐构件聚合、周长×长度的内外表面积、重量（kN）与组汇总。对畸形文档不抛异常，几何 / 引用问题进入结构化 `skipped`。
- `src/csv.ts`：UTF-8 BOM + CRLF + RFC 4180 的按组汇总 / 按构件明细 CSV（数值 12 位有效数字）。
- `src/http.ts`：`GET /api/struct/quantity-takeoff`（JSON 与 `format=csv`；`view=summary|details|both`；`groupId=<正整数>`）。
- `src/tools.ts`：AI 工具 `struct.quantity_takeoff`（read）、`struct.quantity_takeoff_detail`（read）、`struct.export_quantity_takeoff`（irreversible，经现有项目文件写入工具 `file.write` 落盘，L2 逐次确认）。
- `src/index.ts`：插件在 `apply` 时登记工具与只读路由；卸载时一并注销。

## 客户端

`client/index.js` 注册独立一级 Ribbon 页签 `quantity`「工程量」（`order: 1002`，排在「构件设计」1000 与「绘图」1001 之后）及其「工程量」分组命令 `struct.quantity.takeoff`（「工程量统计…」）。不 import `bio-ui` 或其它插件客户端，只走宿主 facade。

`client/quantity-dialog.js` 使用宿主非模态对话框壳，通过 `/api/struct/quantity-takeoff` 读取数据，支持：

- 组选择（全部构件 / 当前文档 groups）与“按组汇总 / 按构件明细”切换；
- 当前范围合计（构件数、内外表面积、体积、重量、质量）与不完整提示；
- 未统计 / 警告、来源 revision/hash 与范围说明、刷新；
- CSV 导出（`api.fileIO.save` 双模：下载或写入当前项目目录）；
- 点击汇总行 / 明细行经现有 `bio:struct-select-request` 事件联动视口选择；
- 插件卸载 / 禁用时注销页签、命令、调试钩子并关闭仍打开的对话框。

## 口径摘要

- 计入 `frame` / `surface` / `solid` / `cable`；`link` 不计入。
- `frame` 外表面积 = 截面外轮廓周长 × 实际长度；封闭空心截面（`circle-tube` / `rect-tube` / `box`）另有内表面积 = 内轮廓周长 × 实际长度；实心 / 开口截面内表面积为 0。杆件与索的表面积为侧表面积，不含端面；相邻构件接触面不扣除。
- `surface` 按有厚度板体：外表面积 = 2 × 平面面积 + 厚度 × 平面轮廓周长，内表面积 = 0。
- `solid` 外表面积为全部外表面面积；`cable` 按圆形截面由面积反推周长 × 长度，内表面积 = 0。
- 变截面按桩号间周长分布积分：`linear` 取两端周长平均，`stepped` 取区间下侧桩号。
- **组合截面（多 part）**：外表面积需要 part 并集轮廓，不能把各 part 周长相加；本版 `outerSurfaceArea` / `innerSurfaceArea` 为 `null`、`surfaceAreaAvailable:false`，并进入 `skipped`（`quantity-surface-unavailable`）。体积、重量、质量仍按材料 part 计入。
- 重量（kN）= 体积（m³）× 文档 `elastic.density`（kN/m³）；质量（t）= 重量 ÷ 9.80665。重度缺失 / 非法时体积保留、重量与质量不可用并进入 `skipped`。
- 组过滤只按当前选中的单个组，成员由 `groupIds` 去重，不解析 `attributes.storey`，不依赖多高层 Addon。未选组时各组汇总行可以重叠，`totals` 是当前范围的去重合计。

## 已知限制

- 组合截面表面积不可用（显式 warning，不按 0 处理）；后续如支持并集轮廓再补。
- 不含钢筋配料表、模板、脚手架、连接件 / 节点板、螺栓 / 焊缝、防火防腐、损耗与造价；不反推求解 / 验算 / 配筋结果。
- 明细 AI 工具默认 200 行、上限 5000 行（`total` / `truncated` 标明截断）；完整数据走 HTTP JSON / 界面导出 / AI 导出 CSV。
- AI 导出复用 `file.write`，受单文件 256KB 上限与 L2 项目上下文约束；界面导出与 HTTP 下载不受 256KB 的 AI 工具限制。
