# @building-in-one/bio-plugin-struct-material-takeoff

结构材料统计（材料表）默认内置插件（ADR-0086）。从当前结构项目文档**只读派生**已建模材料的体积与质量，不写回项目文档、不新增 schema、不依赖求解结果或求解锁。

## 服务端

- `src/takeoff.ts`：唯一的纯派生服务 `computeMaterialTakeoff(doc, …)`；复用 `bio-struct-model` 的 `partGeometry` 与 `bio-struct-analysis` 的面/实体几何判定，按截面 `parts[].materialId` 拆材料，输出 `summary` / `details` / `skipped` / `meta` / `facets`。
- `src/csv.ts`：UTF-8 BOM + CRLF + `csvCell` 转义的 CSV（跟随现有导出格式约定）。
- `src/http.ts`：`GET /api/struct/material-takeoff`（JSON 与 `format=csv`；`view=summary|details|both`；过滤 `memberKind` / `materialKind` / `sectionId` / `groupId`）。
- `src/tools.ts`：AI 工具 `struct.material_takeoff`（read）、`struct.material_takeoff_detail`（read）、`struct.export_material_takeoff`（irreversible，经现有项目文件写入工具 `file.write` 落盘，遵循 L2 权限与当前项目路径规则）。
- `src/index.ts`：插件在 `apply` 时把工具与只读路由登记到 `ctx.bio`，在 dispose / 卸载时一并注销。

## 客户端

`client/index.js` 不新增一级 Ribbon 页签：在既有 `result`（结果）页签注册 `materials` 分组与命令 `struct.material.takeoff`（「材料统计…」/“Material takeoff…”）。对话框使用宿主非模态对话框壳，通过 `/api/struct/material-takeoff` 读取数据，支持汇总/明细切换、过滤、未统计/警告、刷新、CSV 导出（`api.fileIO.save` 双模）以及点击行经现有 `bio:struct-select-request` 事件联动视口选择。

## 口径摘要

- 计入 `frame` / `surface` / `solid` / `cable` 构件；`link` 不计入（连接刚度抽象）。
- 面 `surface.behavior='none'` 只要面截面/材料有效就照常计入。
- 组合截面按每个 part 的真实几何面积计入各自材料，不用换算截面替代。
- 杆件体积按实际几何与截面分布积分；`interiorJoints` / `segments` / `taperSegments` 只是分析离散，不重复计数。
- 体积单位 m³；质量单位 t，按文档 `elastic.density`（kN/m³）÷ `9.80665` 换算；重度缺失/非法时体积保留、质量为不可用并进入结构化 `skipped`。
