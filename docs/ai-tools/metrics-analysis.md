# 经济技术指标：实时核算、快照比选与 metrics.* 工具

> 指标面向"建筑方案"（`arch-scheme`）：`metrics.*` 工具只读当前三维场景与场地上下文，算出总建面 / 计容 / 基底 / 建筑密度 / 容积率 FAR / 最高高度，并与规划限值比对。**面积优先用 arch-mass 的逐层切片**（`arch-mass.context.v1.getFloorAreas()`），没有服务/缓存时回退 AABB 包围盒估算（`caliber.floorAreaSource` 标明来源）、净用地来自场地、超限判定为"当前值 > 限值才超限"；快照只存数字、不写文档。

## 1. 边界先弄清

- 指标插件（`bio-plugin-metrics`）**只装配到 `arch-scheme`**；`modeling`、`cad-only`、`struct`、`bim` 里没有这些工具与「指标」页签。
- 指标工具**不改几何、不写文档**：读的是 `api.viewport.sceneMesh()` 的当前网格快照 + 场地只读服务 `site.context.v1`。
- 快照存在**浏览器 localStorage**（`bio.metrics.snapshots.v1`），最多 10 个，超出丢最旧；它不写 `ArchDocument`、不进撤销栈，换浏览器/清缓存就没了。
- 坐标口径：**Z 向上**，长度 **mm**；结果面积是 **m²**（`mm² / 1e6`），高度是 **m**，容积率与密度是比值（密度百分比 = 比值 × 100）。

## 2. 五条工具与推荐顺序

| 步骤 | 工具 | impact | 说明 |
|---|---|---|---|
| 1 | `metrics.get_kpis` | `read` | 先读：总量 / 净用地 / FAR / 密度 / 限高 / 达标状态 + 口径 + 分业态 + 各限值余量 |
| 2 | `metrics.diagnose_over_limit` | `read` | 哪里超了：逐项当前值、限值、超出多少、余量与可能原因；没有超限就明确说「未超限」 |
| 3 | `metrics.save_snapshot` | `reversible` | 把当前指标存成会话快照，返回 id（`方案 A` 用 `label` 命名） |
| 4 | `metrics.compare_snapshots` | `read` | 两个快照 / 快照 vs 当前 的差异表；`delta = a − b` |
| 5 | `metrics.export_report` | `read` | 生成 Markdown / CSV / HTML 报表**文本**；不写服务器文件、不落盘 |

推荐顺序：先 `metrics.get_kpis` 拿到当前口径与余量，需要审查时用 `metrics.diagnose_over_limit`；要比较方案就先 `metrics.save_snapshot`，改完体块再 `metrics.compare_snapshots`（`a: current`、`b: <快照 id>`）；汇报前用 `metrics.export_report` 取 Markdown/HTML 文本，由用户自己在面板里下载文件。

## 3. 判定口径（模型最容易搞错的地方）

- **面积优先用逐层切片**：体块插件（`arch-mass`）把逐层面积发布成只读服务 `arch-mass.context.v1.getFloorAreas()`；某体块 `enableLevels !== false` 且切片有正面积层时，总建面/计容面积用逐层面积之和（方法 `sliced`，引擎 `methods.exact: true`）。没有该服务 / 缓存为 `null` / 切片全空 / `enableLevels:false` 时**逐体块回退** AABB 估算（方法 `estimated`），并在 `warnings` 里写明原因——**不会用估算值假装精确**。
- **基底仍是 AABB 估算**：每个 body 全部顶点在 XY 平面的轴对齐包围盒 → 4 点矩形。旋转/异形体块会被包围盒放大，**建筑密度可能偏高**；基底面积不因逐层切片而变精确，`caliber.footprint` 恒为 `aabb-bbox`。
- **净用地来自场地**：`site.context.v1` 的 `siteBoundary.netArea`（mm²）。没有场地服务/没有绑红线时 FAR 与密度是 `null`（状态 `unbound`），工具**不编造**默认用地面积。
- **超限判定是边界敏感的**：`当前值 > 限值` 才超限，`当前值 ≤ 限值`（**正好等于限值**）算达标。高度用 `maxZ − minZ`（mm）与 `maxHeight`（mm）比较。
- **回退时仍按估算**：未切分层楼的建筑 `层数 = height ÷ 参考层高（默认 3000 mm）四舍五入`，再乘基底面积；`methods.hasEstimated: true` 时面积是估算值。
- **建筑密度按投影并集**：多单体地面正投影的并集 ÷ 净用地面积，裙房/塔楼重叠不重复计。
- **快照只存数字**：`{totals, site, byUseType}` + 口径 `source`；没有网格、没有几何。快照里的 FAR/密度等是**保存那一刻**的值，不会随场景变化自动更新。

## 4. 导出（`metrics.export_report` / 面板按钮）

| 格式 | 内容 | 适用 |
|---|---|---|
| `markdown` | 项目/城市/口径、汇总、分业态、限值达成、对比表、快照清单、免责声明 | 粘进汇报文档、交给模型总结 |
| `csv` | 表头 `metric,value,unit,limit,status`，含总量与分业态行 | Excel / 表格软件（面板下载带 UTF-8 BOM） |
| `html` | 自包含内联 CSS、无外链资源，含免责声明「计算摘要，不替代报建/审查」 | 单独打开、打印、另存 PDF |

- 工具**只回文本**（`content` + `fileName` + `mime` + `bytes`），**不写服务器文件**；要落盘请用户点「指标看板 → 导出」。
- 报表里的缺失值一律写 `—`（CSV 写空单元格 + `not-set` / `unbound` 状态），**不写 0**：`FAR 0.00` 与 `FAR —` 是两件不同的事。
- 导出内容与屏幕看板是**同一份 result**，不重算；文件名形如 `经济技术指标-上海市-20261213.md`。

## 5. 常见失败与修正

- `当前没有可用的指标结果（status: no-viewport / no-mesh）` → 让用户先在三维视口里放体块；工具不会用 0 值伪造指标。
- `当前没有可用的指标结果（status: idle）` → 指标还没算过；打开「指标看板」或调用 `metrics.get_kpis`（会触发一次只读重算）。
- `找不到快照 id "..."` → 用返回里列出的可用 id；没有快照就先 `metrics.save_snapshot`。
- `a 和 b 是同一份快照` → 换一个 id，或把一侧设为 `current`。
- `快照保存失败：...` → 宿主没有 localStorage / 隐私模式 / 额度满；**不会假装保存成功**，可先清理旧快照再试。
- `不支持的导出格式` → `format` 只能是 `markdown` / `csv` / `html`。

## 相关工具（真实名）

- `metrics.get_kpis`：读当前经济技术指标 KPI、口径与分业态（只读）。
- `metrics.diagnose_over_limit`：逐项超限诊断，给当前值/限值/超出量/原因提示（只读）。
- `metrics.save_snapshot`：保存会话内指标快照（不写文档、不进 undo）。
- `metrics.compare_snapshots`：对比两个快照或快照 vs 当前，出差值表（只读）。
- `metrics.export_report`：生成 Markdown / CSV / HTML 指标表文本（只读、不落盘）。
- 上游：`site.get_context` 读净用地与规划限值（FAR/密度/限高来自场地），`site.set_location` / `site.bind_boundary` 先配置场地；`cad.get_state` / `cad.list_objects` 找场景对象。
- 体块联动：`arch_mass.get_context` 读层表/业态/窗墙比，`arch_mass.assign_building` 给体块标注业态与计容，`arch_mass.compute_floor_areas` 可单独核对逐层切片面积（也是指标精确面积的来源）。
