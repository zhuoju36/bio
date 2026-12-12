# 建筑方案场地规划：真北、红线退距、控高包络与 site.* 工具

> 场地面向"建筑方案"（`arch-scheme`）：`site.*` 工具把场地基准写进文档级 `bio.site.context.v1`（真北/经纬度/红线/控高/地形/周边遮挡体标记），再复用同一份上下文给日照与指标。工具写文档是**一条 undo**（绑红线是两条：对象角色 + 文档），只读工具不写任何东西。

## 1. 边界先弄清

- 场地插件（`bio-plugin-site`）**只装配到 `arch-scheme`**；`modeling`、`cad-only`、`struct`、`bim` 里没有这些工具。
- 几何仍归 `cad3d` 的 `ArchDocument`：红线、退界线、周边白模都是标准三维对象，可以正常选择/捕捉/保存/撤销。场地工具**不复制几何**，只写角色与场地语义。
- 坐标口径：**Z 向上**，长度 **mm**，面积 **mm²**（工具另给 `netAreaM2`，按 `1 m² = 1e6 mm²` 换算，仅方便读数）。
- 场地上下文写的是**文档级** `userStrings['bio.site.context.v1']`；外部（另一个标签页/`.3dm` 打开）改文档不会自动推送到日照插件。

## 2. 五条工具与推荐顺序

| 步骤 | 工具 | impact | 说明 |
|---|---|---|---|
| 1 | `site.get_context` | `read` | 先读：经纬度/真北、红线净面积、控高与退距规则、周边遮挡体数量、地形 |
| 2 | `site.set_location` | `reversible` | 城市预设（北京/上海/广州/哈尔滨/乌鲁木齐）或直接给经纬度 + 真北偏角；越界**拒绝**，不钳制 |
| 3 | `site.bind_boundary` | `reversible` | 把闭合对象绑为用地红线；返回净面积；**两次写、两条 undo**（对象角色 + 文档） |
| 4 | `site.generate_setback` | `reversible` | 按 `default` / `bySide`（方向或 `edge-N`）/ `byEdge`（1 基边序号）生成退界线；返回 id、面积、undo 条数 |
| 5 | `site.check_envelope` | `read` | 按**红线挤出**控高包络，返回超界 bodyId 与 `height` / `horizontal` 原因；无快照时 `{ok:false,error}`，不抛 |

推荐顺序：先 `site.get_context` 看有没有场地，再 `site.set_location` 建基准，然后 `site.bind_boundary` → `site.generate_setback`，最后 `site.check_envelope` 核查；日照有需要时再用 `sunlight.*`（场地会给它默认真北与高程基准）。

## 3. 判定口径（模型最容易搞错的地方）

- **边界点不算超界**：体块顶点正好落在退界线/红线上、或顶面正好等于控高，都不报超界（射线法 + 1e-6 mm 容差）。
- **包络按红线挤出**：控高包络的底面是**用地红线**，不是退界线；超界判定的水平范围优先用**退界线**（没有退界线时退回红线）。
- **只查顶点**：水平判定逐顶点做内外测试，不查两点之间的边；顶点太多时按上限抽稀并在结果 `truncated:true` 如实说明。
- **退距规则**：优先级 `byEdge[边]` > `bySide['edge-N']` > `bySide[方向]` > `default`；某条边没有规则时**整体失败**，不会默认 0。退距是正数内缩，miter 尖角截断在 `warn` 里报告。
- **周边遮挡体标记不影响遮挡集合**：`context.contextOccluders` 只用于展示与统计；日照射线仍然对**全部** `sceneMesh()` 网格求交（保守，不漏遮挡）。

## 4. 与日照（`bio-plugin-sunlight`）的联动

- 场地发布只读服务 `site.context.v1`；日照插件在 `apply` 时读取，把经纬度/真北当**默认值**（来源显示「场地」）。用户在日照面板改过对应字段后来源变「本地」，场地再变不再覆盖用户的选择。
- **高程基准**：`terrain.elevation`（或 `heightmap` 在采样点 `[x, y]` 处的双线性高程）加到**采样点 Z** 上（`Z += h`）；场景网格（遮挡体）本身不动。cad3d 默认单位 mm，地形高程也是 mm，两者直接相加不换算。
- 日照报告/摘要会写「遮挡体 N 个（其中周边标记 M 个）」与「场地高程」；没有 site 服务时报告保持原结构（不写场地基准段）。

## 5. 常见失败与修正

- `文档还没有场地上下文` → 先 `site.set_location`（经纬度 + 真北是场地上下文的必填项）。
- `纬度必须落在 −90…90` / `经度必须落在 −180…180` / `真北偏角必须在 [-360, 360] 内` → 改输入；工具**不静默钳制**。
- `没有找到城市「…」` → 用预设 id（`beijing`/`shanghai`/`guangzhou`/`harbin`/`urumqi`）或中文名，或改给 `latitude`+`longitude`。
- `生成退界线需要先绑定用地红线` → 先 `site.bind_boundary`。
- `退距生成失败：…` → 退距过大/尖角/自交；减小退距或改逐边规则，失败时**零写入**。
- `当前宿主没有三维视口` / `视口还没有网格快照` → `site.check_envelope` 读不到体块；让用户先在三维视口加载/创建体块，不要用别的工具伪造。

## 相关工具（真实名）

- `site.get_context`：读场地上下文（只读）。
- `site.set_location`：设置城市/经纬度/真北（写文档，一条 undo）。
- `site.bind_boundary`：绑定用地红线（两次写、两条 undo）。
- `site.generate_setback`：按退距生成退界线（脚本 + 文档，1–2 条 undo）。
- `site.check_envelope`：控高/退界超界检查（只读）。
- 下游：`sunlight.get_state` / `sunlight.run_analysis` / `sunlight.export_report` 读取场地默认值并写场地基准；`cad.list_objects` 用来找可绑定的闭合对象 id。
