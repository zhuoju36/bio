# @building-in-one/bio-plugin-struct-material-takeoff

结构材料统计（材料表）默认内置插件（ADR-0086）。从当前结构项目文档**只读派生**已建模材料的体积与质量，不写回项目文档、不新增 schema、不依赖求解结果或求解锁。

## 服务端

- `src/takeoff.ts`：唯一的纯派生服务 `computeMaterialTakeoff(doc, …)`；复用 `bio-struct-model` 的 `partGeometry` 与 `bio-struct-analysis` 的面/实体几何判定，按截面 `parts[].materialId` 拆材料，输出 `summary` / `details` / `skipped` / `meta` / `facets`。
- `src/csv.ts`：UTF-8 BOM + CRLF + `csvCell` 转义的 CSV（跟随现有导出格式约定）。
- `src/http.ts`：`GET /api/struct/material-takeoff`（JSON 与 `format=csv`；`view=summary|details|both`；过滤 `memberKind` / `materialKind` / `sectionId` / `groupId`）。
- `src/tools.ts`：AI 工具 `struct.material_takeoff`（read）、`struct.material_takeoff_detail`（read）、`struct.export_material_takeoff`（irreversible，经现有项目文件写入工具 `file.write` 落盘，遵循 L2 权限与当前项目路径规则）。
- `src/index.ts`：插件在 `apply` 时把工具与只读路由登记到 `ctx.bio`，在 dispose / 卸载时一并注销。

## 客户端

`client/index.js` 不新增一级 Ribbon 页签：在既有 `member-design`（「构件设计」）页签注册 `materials` 分组（组标题「材料」）与命令 `struct.material.takeoff`（「材料统计…」/“Material takeoff…”），位于构件设计页现有分组（钢结构 10s / 混凝土 20s / 铝合金 30s / 木结构 40s）之后的 order 50。不放 `result` 页是因为材料统计不要求先求解，而结果页在无结果 / 结果过期时按既有规则禁用。对话框使用宿主非模态对话框壳，通过 `/api/struct/material-takeoff` 读取数据，支持汇总/明细切换、过滤、未统计/警告、刷新、CSV 导出（`api.fileIO.save` 双模）以及点击行经现有 `bio:struct-select-request` 事件联动视口选择。插件卸载 / 禁用时除注销命令与调试钩子外，会关闭仍打开的材料统计对话框。

## 口径摘要

- 计入 `frame` / `surface` / `solid` / `cable` 构件；`link` 不计入（连接刚度抽象）。
- 面 `surface.behavior='none'` 只要面截面/材料有效就照常计入。
- 组合截面按每个 part 的真实几何面积计入各自材料，不用换算截面替代。
- 杆件体积按实际几何与截面分布积分；`interiorJoints` / `segments` / `taperSegments` 只是分析离散，不重复计数。
- 体积单位 m³；质量单位 t，按文档 `elastic.density`（kN/m³）÷ `9.80665` 换算；重度缺失/非法时体积保留、质量为不可用并进入结构化 `skipped`。
- **`general` 等效截面不支持**：v8 的 `general` part 只存显式 `A/I/J` 等力学等效特性，没有可反推的真实材料轮廓（S2K SD Section 等导入也会产生这种单材料 general part）；uniform frame、stepped / linear 变截面、组合截面、面截面等入口都显式 `skipped`（`section-part-equivalent-unsupported`，`partial:false`），绝不按等效面积乘长度静默计入。
- **面截面 part 数量校验**：v8 面截面必须恰好 1 个 `rect` / `circle` part；畸形多 part 或其它形状显式 `skipped`（`section-part-invalid`），不会把同一块面面积按每个 part 重复计入。
- **变截面支持范围**：`stepped` 支持非组合且单一材料 part 的均匀截面（`general` 仍按等效截面跳过）；`linear` 仅支持与现有派生 `interpolatePart` 一致的 `rect` / `circle` / `circle-tube` / `rect-tube` / `I` / `box` 同形状同材料 part。`tee` / `channel` / `angle` / `zed` / `rebar-layer` 等线性变截面显式 `skipped`（`taper-section-unsupported`），请改用 `stepped` 或拆成多根常截面构件。

## 已知限制

- AI 导出工具复用宿主现有项目文件写入工具 `file.write`：继承单文件 256KB 上限，并要求 L2 项目上下文（`ToolExecution.projectId`）；界面导出与 HTTP 下载/落盘不受 256KB 的 AI 工具限制（仍受统一文件 I/O 配置限制）。
- 明细 AI 工具默认返回 200 行、`limit` 上限 5000 行（`total` / `truncated` 标明截断）；完整数据走 HTTP JSON / 界面导出 / AI 导出 CSV。
- CSV 与既有结果 / 模型导出同口径（UTF-8 BOM、CRLF、RFC 4180），未做电子表格公式注入中和。
