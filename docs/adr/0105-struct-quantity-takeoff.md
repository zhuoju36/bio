# ADR-0105：结构工程量统计——按编组只读派生内外表面积、体积、重量与质量

> **术语沿革（ADR-0107）**：本文中的 `bio-suite-*` / Suite / `BIO_SUITES_DIR` / `bio suite` 等名称已统一为 `bio-bundle-*` / Bundle / `BIO_BUNDLES_DIR` / `bio bundle`；历史正文保留原貌，实施与新增文档以 ADR-0107 为准。


- **状态**：已实施（2027-01-02 修订：材料统计插件移除，体积/质量派生核心并入本插件）
- **日期**：2027-01-02
- **影响**：
  - 新增 `@building-in-one/bio-plugin-struct-quantity-takeoff`（服务端派生/HTTP/AI + 客户端独立 Ribbon「工程量」页签与统计对话框）
  - `@building-in-one/bio-suite-struct` 与内置 struct profile 默认装配该插件
  - 体积/质量/未统计派生核心并入本插件 `src/material-core.ts`（原 ADR-0086 能力）；材料统计插件、Ribbon 入口、HTTP 与 AI 工具统一移除
  - `bio-core` 的 L2 项目操作清单登记 `struct.export_quantity_takeoff`
  - `docs/ai-tools/`、Skill 生成器与结构数据清单纳入工程量主题
  - 不修改结构文档 schema、求解协议或派生口径

---

## 背景

1. 结构材料统计（[ADR-0086](0086-struct-material-takeoff.md)）已经提供按材料汇总 / 按构件明细的体积与质量，并支持 `groupId` 过滤，但入口在“构件设计”页签、采用体积/质量口径，不提供构件内/外表面积与重量（kN）。
   后续用户裁定材料统计与工程量统计重复，移除材料统计；其体积/质量派生能力并入工程量插件，确保只保留一个用户入口。
2. 用户需要独立的“工程量”入口：以**用户选择的编组**为范围，逐构件给出内表面积、外表面积、体积与重量，并能直接看出未统计/不可用项。
3. 结构模型已有截面 `parts[]`（具体形状与尺寸）和构件 `groupIds`；可以直接从当前文档只读派生上述量，不应写回文档或依赖求解结果。
4. 按仓库“AI 是一等公民”约束，新增的读取、分析与导出能力必须同步提供 AI 工具、手册归属与测试。

---

## 决策

### 1. 独立插件与独立 Ribbon 页签

- 新包 `@building-in-one/bio-plugin-struct-quantity-takeoff`，默认加入 `bio-suite-struct` 与内置 struct profile，不包装成可选 Addon。
- 客户端注册一级 Ribbon 页签 `quantity`「工程量」，`order: 1002`（排在“构件设计”1000 与“绘图”1001 之后）；页签内注册「工程量」分组与命令 `struct.quantity.takeoff`「工程量统计…」。
- 命令在有项目文档时可用、不依赖求解结果；对话框使用宿主非模态窗口，支持按组筛选、“按组汇总 / 按构件明细”、当前范围合计、未统计/警告、范围说明、刷新、CSV 导出与视口选择联动。
- 客户端仍通过宿主 facade 贡献页签/命令/对话框，不 import `bio-ui` 或其它插件客户端；颜色、间距、字号只用 `--bio-*` token。

### 2. 单一派生来源：内置材料派生核心，不重算体积/质量

- 工程量服务通过内置的 `readMaterialTakeoff` / `computeMaterialTakeoff`（`src/material-core.ts`，原 ADR-0086 派生核心）取得未过滤的体积、质量（t）、未统计项与组 facets，再按构件聚合，并补充表面积与重量（kN）。HTTP、AI 工具、CSV 与界面共用这一份结果。
- 未带 `groupId` 时一次性派生全部构件，再按组生成汇总行；带 `groupId` 时只保留该组成员。同一构件属于多个组时，单组结果内按构件去重；未选组时的各组行可能重叠，因此明确“不能跨组直接相加”，`totals` 始终是当前范围的去重合计。
- 组语义只使用构件的 `groupIds`（显式编组事实）；不解析 `attributes.storey`，不依赖多高层 Addon。

### 3. 几何口径

- **frame**：外表面积 = 截面外轮廓周长 × 构件长度；内表面积 = 封闭空心截面内轮廓周长 × 构件长度（`circle-tube`、`rect-tube`、`box`），实心与开口截面内表面积为 0。杆件表面积按侧表面积计，不含端面；相邻构件接触面不扣除。
- **变截面**：`linear` 按桩号间两端周长平均积分（支持的形状周长对插值参数为一次函数），`stepped` 取区间下侧桩号；`interiorJoints` / `segments` / `taperSegments` 不重复计数。
- **surface**：按有厚度板体，外表面积 = 2 × 平面面积 + `thickness` × 平面轮廓周长，内表面积 = 0。
- **solid**：外表面积为全部外表面面积之和（`tet4` 四个三角面；`hex8` 六个四边形按 1-2-3 + 1-3-4 三角化），内表面积 = 0。
- **cable**：按圆形截面由 `cableSections[].area` 反推周长 `2·√(π·A)`，乘以长度得到外表面积，内表面积 = 0。
- **组合截面（多 part）**：外/内轮廓是并集边界，不能把各 part 周长相加（会重复计入内部接合面）；本版把 `outerSurfaceArea` / `innerSurfaceArea` 标为不可用（`null`、`surfaceAreaAvailable:false`）并写入 `skipped`（`quantity-surface-unavailable`，warning、partial），体积、重量、质量继续按材料 part 计入。这是显式边界，不是 0。
- 形心偏移/组合并集/圆角忽略等与现有截面名义尺寸几何同口径；截面尺寸或几何非法沿用内置材料派生的 `skipped`。

### 4. 重量与质量

- 重量与质量沿用材料的 `elastic.density`（kN/m³）唯一来源：`重量(kN) = 体积(m³) × 重度(kN/m³)`；`质量(t) = 重量(kN) ÷ 9.80665`。
- 图表与 API 同时返回 `weight`（kN）与 `mass`（t），避免把“重量”误解为荷载工况设计值；重度缺失/非法时体积与表面积仍展示，`weight` / `mass` 为 null 并沿用内置材料派生的 warning；重度 0 合法。

### 5. 结果、HTTP 与 AI 工具

- 结果对象包含：`summary`（按组汇总行）、`totals`（当前范围合计）、`details`（逐构件行：长度、内外表面积、体积、重量、质量、材料、组）、`skipped`、`meta`（来源 revision/hash、生成时间、单位、口径、计数）与 `facets.groups`。
- `GET /api/struct/quantity-takeoff`：`view=summary|details|both`、`groupId=<正整数>`、`format=json|csv`；只读、无文档/无工作台返回明确错误，不要求求解、不产生 409。CSV 沿用 UTF-8 BOM + CRLF + RFC 4180；`sink=path&path=` 继续由 demo 宿主统一文件 I/O 处理。
- AI 工具：
  - `struct.quantity_takeoff`（read）：按组汇总 + totals + skipped/meta/facets；
  - `struct.quantity_takeoff_detail`（read）：逐构件明细，支持 `limit`（缺省 200、上限 5000）与 `groupId`；
  - `struct.export_quantity_takeoff`（irreversible）：导出当前视图 CSV，经宿主 `file.write` 写盘，并登记进 L2 项目操作清单；逐次确认、路径规则与 256KB 上限沿用既有导出契约。
- 导出工具 `view` 必填；读工具的 `groupId` 省略等于全部构件。工具描述、参数与手册同步，索引由生成器维护。

### 6. 验证

- 服务端测试覆盖：各截面周长公式（圆管/方管/箱形/不等翼缘工字形/T/槽/角/Z/钢筋层）、四类构件的四量、组合截面表面积不可用但体积/重量仍计入、线性/阶梯变截面、索、空组、多组重叠不重复、无效组/畸形输入的 issues、重量/质量换算、CSV、HTTP、AI 工具契约与权限、插件注销。
- 客户端测试覆盖：页签/命令注册与卸载、无文档禁用原因、非模态对话框、组选择请求、汇总/明细切换、totals/未统计、视口联动与 CSV 导出。
- 结构套件装配测试确认新插件默认装配且不是 Addon；demo 的 struct profile 与 server sink 路径同步。

---

## 被否的替代方案

1. **只扩展材料统计插件并把对话框加在“构件设计”页签**：不能满足“独立工程量插件 + 独立 Ribbon 标签页”的产品入口要求，也会让材料表与工程量在筛选、合计和表面积口径上继续混在一个视图里。
2. **把组合截面各 part 周长相加当外表面积**：会把 part 间接合面重复计为外表面，数字看似合理但物理含义错误；应显式不可用，等待并集轮廓能力。
3. **维护两套体积/质量算法**：会让材料表与工程量的数字漂移；体积/质量派生核心由工程量插件内置拥有，只保留一套可审计口径。
4. **把工程量写入文档字段**：交付数据随模型变化，保存副本会过期；仍保持只读派生。
5. **仅做 UI 或仅做 AI 工具**：违反“AI 是一等公民”与界面/HTTP/导出同源要求。

---

## 后果与风险

- 新增一个默认插件会增加 struct profile 的装配项和客户端包；它可按插件管理关闭。材料统计插件已移除，工程量统计是唯一的材料体积/质量用户出口。
- 组合截面表面积缺失会显式出现在未统计/警告中；用户如需要该量，需要先把组合截面拆成单一真实轮廓或等待后续并集轮廓实现。
- 表面积不含端面、不扣相邻接触面，板体包含顶底与侧边，体块为全外表面；这些口径在 UI 提示、工具描述、CSV 元数据与本文档中保持一致，避免被当作模板/涂装净量。
- 重量（kN）是物理重度换算量，不是荷载组合设计值；重度缺失时不静默按 0。

---

## 关联

- [ADR-0086](0086-struct-material-takeoff.md)：结构材料统计（体积/质量派生与导出契约）
- [ADR-0035](0035-generic-explicit-groups.md)：通用显式编组（`groupIds`）
- [ADR-0016](0016-llm-as-caller.md)：AI 工具契约与确认闸门
- [ADR-0084](0084-ai-project-permissions.md)：AI 项目级权限（L2 逐次确认）
- [ADR-0044](0044-ai-tool-manual-on-demand.md)：AI 工具手册与索引生成
- [ADR-0085](0085-struct-multistory-addon-ribbon-and-storey-groups.md)：可选 Addon 与独立 Ribbon 页签约定
- [结构数据清单](../struct-data-inventory.md)
- [工程量 AI 工具手册](../ai-tools/quantity-takeoff.md)
