# BIM 查看：只读 IFC 查询、楼层隔离、按属性着色与测量（bim.* 工具）

> BIM 查看器（`bim` profile / `bio-plugin-bim`）只做 IFC 的**渲染与查看**：真相是外部 IFC 文件，不是项目文档。`bim.*` 五条工具全部是只读查询/查看状态工具——不写 IFC、不做建模或求解、不派生分析模型；`isolate_storey` 与 `color_by_property` 只改视图配置（随项目文档持久化；当前选择仍是会话状态），不调用保存、不产生 undo。

## 1. 边界先弄清

- **只读，不改 IFC**：不写 IFC 文件、不修改 `bim-project` 里的链接记录、没有建模/求解/IDS 工具。IFC 是交换视图（ADR-0003），项目文档只存链接与视图状态。
- **数据源唯一**：项目里的链接（`bim.list_elements` 返回的 `linkId`）→ 每个链接一个 `bim-store`（树/几何/属性/视图状态）。工具复用 `project-store`/`bim-store` 现有接口，不另读 IFC、不建第二套数据。
- **视图配置随项目持久化，当前选择仍是会话状态**：`isolate_storey` 只改该链接的楼层隔离（`soloStoreyId`）；`color_by_property` 只改按属性着色规则（属性集/属性名；颜色映射由规则重算）。项目保存时它们随 `bim-project.view` 持久化（`view.storeyFilters`、`view.colorByProperty` 只存规则，不存颜色），但工具本身不写 IFC、不修改项目链接记录、不调用保存、不产生 undo；不改变选择集、不改变逐构件隐藏。
- **不是建模工具**：不要用这些工具"生成墙/改尺寸/导 IFC"；没有此类命令。
- **需要项目里已有 IFC 链接**：无项目/无链接/模型树未加载/链接不存在时工具返回 `{ ok:false, error }`，不抛异常。
- **Y-up 与米**：BIM/IFC 场景是 Y-up；几何、链接对齐平移与 `measure` 的距离单位都是**米**。

## 2. 五条工具与推荐顺序

| 步骤 | 工具 | impact | 说明 |
|---|---|---|---|
| 1 | `bim.list_elements` | `read` | 按 `linkId` / `storeyId` / `storeyName` / `type` / `name` / `guid` 查构件；分页 `offset` + `limit`（默认 50，上限 500） |
| 2 | `bim.get_element` | `read` | 按 `linkId` + `elementId`/`guid` 读一个构件的属性集（Pset → 属性名/值/可选单位）；不改变选择 |
| 3 | `bim.isolate_storey` | `read` | 按 `linkId` + `storeyId` 隔离显示该楼层；`clear:true` 清除该链接的楼层隔离 |
| 4 | `bim.color_by_property` | `read` | `mode=catalog` 读/取属性目录；`mode=apply` 按（属性集, 属性名）着色；`mode=clear` 恢复按 IFC 类型着色 |
| 5 | `bim.measure` | `read` | 两点 / 两条链接（或构件）的 AABB 最近距离、中心距与包围盒（米） |

推荐顺序：先 `bim.list_elements` 拿 `linkId`、`elementId`、楼层 id 与类型；需要属性先 `bim.get_element`，需要属性对先用 `bim.color_by_property(mode="catalog")` 再 `apply`；看某一层用 `bim.isolate_storey`，测距用 `bim.measure`。不要凭空编造 `linkId`/`elementId`/`storeyId`。

## 3. 口径（模型最容易搞错的地方）

- **`list_elements` 的分页**：返回 `totalMatched` / `offset` / `limit` / `returned` / `hasMore` / `nextOffset` 与 `elements` 数组；`limit` 超过 500 直接按参数错误拒绝，不静默截断；`offset` 超出匹配总数给可读失败。无匹配构件也返回 `{ ok:false }`（列出过滤条件），先放宽条件再试。
- **GUID 与名称匹配**：`guid` 精确匹配（大小写不敏感）；`name`/`storeyName` 是名称包含（大小写不敏感）；`type` 是 IFC 类型精确匹配（大小写不敏感，如 `IFCWALL`）。`list_elements` 默认查项目内全部已加载链接，**不同链接的 expressID 可能相同**，务必按返回的 `linkId` 区分。
- **`get_element` 的唯一性**：`elementId` 与 `guid` 只能给一个；省略 `linkId` 时跨链接查询，若匹配到多个构件会报"不唯一"并列出匹配项（如两个链接都有 `40` 号构件），此时带 `linkId` 重试。属性值一律保持 IFC 的字符串口径，`unit` 只在 IFC 显式给单位时出现；没有属性集的构件返回空数组，不是失败。
- **`isolate_storey`**：`storeyId` 与 `clear:true` 二选一；`storeyId` 必须是该链接模型树里的楼层 id（不是名称），未知楼层报错并列出可用楼层。它只改楼层隔离，不改变逐构件隐藏/隔离选中/选择集；`clear:true` 只清 `soloStoreyId`（不清逐构件隐藏）。
- **`color_by_property`**：`apply` 前会校验 `(propertySet, propertyName)` 在属性目录里存在，拼错不会"全部缺失"却假装成功；颜色/缺失/冲突计数由 M2 的 `store` 规则给出（`counts.total/value/missing/empty/conflict`），工具不重复实现颜色逻辑。`apply` 失败保留上一次成功着色；`clear` 恢复按 IFC 类型着色。`catalog` 只含 distinct 属性对 + 覆盖构件数，不含逐构件属性。
- **`measure` 的语义**：每个端点 `a`/`b` 是"点"（`x`/`y`/`z`，项目坐标/米）或"包围盒"（`linkId`，可选 `elementId`=构件 id/GUID；省略 `elementId` = 整条链接）二者之一。点视为退化的 AABB；两个 AABB 的最近距离（重叠为 0）是 `distanceM`，另给 `centerDistanceM`、`distanceMm` 与两端 `min/max/center`。链接/构件包围盒已应用链接对齐变换；米保留 6 位小数、毫米保留 3 位。
- **按楼层惰性加载与 LRU**：`measure` 只读取**当前已加载**的几何。隐藏/被释放的楼层不在链接包围盒里（工具给 `warnings` 说明）；构件几何未加载时明确失败并提示先显示该楼层。不要拿"整条链接包围盒"当全模型精确包围盒去对账。

## 4. 常见失败与修正

- `项目里还没有 IFC 链接` → 需要用户先在「BIM 查看」导入 IFC 或打开项目；AI 没有导入/新建工具，不要伪造 `linkId`。
- `找不到 IFC 链接「…」` → 用 `bim.list_elements`（不传 `linkId`）看当前项目的链接；链接可能已被卸载。
- `模型树尚未加载完成` → 树/几何仍在异步读取；稍后重试，不要把它当成"构件不存在"。
- `没有匹配的构件（条件：…）` → 放宽 `type`/`name`/`guid`/`storeyId` 条件；`list_elements` 无匹配是失败，不是空成功。
- `构件标识不唯一` → 两链接 expressID 撞车或标识在多个链接命中；带 `linkId` 重试。
- `属性目录里没有（属性集=…，属性名=…）` → 先 `bim.color_by_property(mode="catalog")` 取真实属性对；不要凭 IFC 规范猜属性名。
- `找不到楼层 id「…」` → 用 `bim.list_elements` 看该链接的楼层 id；`isolate_storey` 只接受楼层 id，不接受名称。
- `几何尚未加载` / `没有已加载的几何` → 先让该楼层可见并等待几何加载（或让用户缩放/显示全部）；工具不修改可见性，只有 `isolate_storey` 改楼层隔离。
- `clear=true 时不要同时给 storeyId` / `需要给 storeyId 或 clear=true` → 严格二选一。

## 相关工具（真实名）

- `bim.list_elements`：按链接/楼层/类型/名称或 GUID 查询并分页构件（只读）。
- `bim.get_element`：按链接 + elementId/GUID 读取单个构件的属性集（只读，不改选择）。
- `bim.isolate_storey`：按链接 + 楼层 id 隔离显示；`clear:true` 清除楼层隔离（只读视图状态）。
- `bim.color_by_property`：读属性目录 / 按（属性集, 属性名）着色 / 清除（只读视图状态，复用 M2）。
- `bim.measure`：两点或两个链接/构件包围盒的最近距离（米，只读几何）。
