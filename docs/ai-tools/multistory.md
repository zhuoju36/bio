# 多高层结构：显式楼层编组、自动划层、楼层表与楼层指标

> 多高层是**可选官方 Addon**（默认 `struct` 不含它）：安装 `@building-in-one/bio-bundle-addon-struct-multistory`（`extends: struct`）后才出现 `storey.*` 指标、`struct.*storey*` 工具、「多高层」Ribbon 与 `/api/struct/multistory/*` 路由；未安装时工具不存在、相关文档仍可按通用编组只读打开。

## 1. 两种楼层编组（先读懂再写）

- **显式楼层编组（推荐）**：任意 `membership: 'explicit'` 的通用编组（`kind` 可为 `selection` / `group`），保留原有名称、成员、颜色、施工阶段引用，只额外写入 `attributes.storey = { elevation, height, tower?, order? }`：
  - `elevation` 层底标高（m，有限数）；`height` 层高（m，有限数且 `>= 0`）；`tower` 可选塔号；`order` 可选层序（展示排序）。
  - 取消指定只删除 `attributes.storey`，原组无损保留。
  - 节点作用域**只**来自该组自身 `jointIds` ∪ 该组成员/连接端点 `joints`（按 `NODE_SNAP_TOLERANCE` 映射到分析结点）。**多塔同标高不会串层**；只看楼面构件、缺层底节点时，只在**同塔**找紧邻下一层的层顶作底参照；仍找不到则显式 skipped。
- **规则楼层编组（兼容旧文档）**：`kind: 'storey'` 且 `membership` 省略/`resolved`，几何在 `attributes.elevation / height`，成员按全模型最低控制点标高带派生。保持旧行为，但**不能**用 `struct.set_storey_groups` 修改（请直接改 `attributes` 或用显式编组）。

自动划层（`struct.propose_storeys`）会创建 `kind:'storey'`、`membership:'explicit'` 的新组，并写入成员 `groupIds`、组侧 `jointIds` 与 `attributes.storey`；它是**显式**组，之后可用 `struct.set_storey_groups` 改名/改标高/取消指定。

## 2. 工具怎么选

| 目标 | 工具 | 影响面 | 关键点 |
| --- | --- | --- | --- |
| 看现有楼层与候选显式组 | `struct.list_storeys` | read | 返回楼层编组（显式+规则）与全部显式编组；含成员/节点数、标高/层高、`suggested`（按节点 Z 推算，纯楼面可能是 `height: 0`） |
| 指定/更新/取消显式楼层 | `struct.set_storey_groups` | reversible | `assignments` 非空数组；`clear: true` 只删 `attributes.storey`；一次调用一个事务 = **一步撤销**；不能改规则组 |
| 按模型标高自动划层 | `struct.propose_storeys` | reversible | `dryRun: true` 只返回预览不改文档；可调 `tolerance`（m，缺省 0.001）、`tower`、`namePrefix` |
| 读楼层指标/导出 CSV | `struct.storey_metrics` | read | 按塔号/楼层/工况返回详情；`format:'csv'` 同时给同口径 CSV 文本；不自动求解、旧结果会标 `stale` |

## 3. 推荐流程（先读后写、先预览后应用）

1. `struct.list_storeys` 看现有组与建议几何；要新建组就记下显式编组的 `groupId`，不要凭名字猜 id。
2. 指定已有组：`struct.set_storey_groups`，每个 assignment 给 `groupId` + `elevation` / `height`（可选 `tower` / `order`）。纯楼面组自动推算的层高是 0，需补真实层高。
3. 自动划层：先 `struct.propose_storeys` + `dryRun: true` 看方案；调整 `tolerance` / `tower` / `namePrefix` 后去掉 `dryRun` 应用（会一次性创建全部显式楼层组，一步撤销）。
4. 有可用求解结果后再 `struct.storey_metrics`（按 `caseName` 可只看一个工况/组合）。默认求解由用户点击触发；AI 不自行求解。
5. 需要导出：`format: 'csv'` 取文本；GUI 用「多高层 → 楼层指标表… → 导出 CSV」。

## 4. 指标口径与跳过（不得把 skipped 当 0）

- 指标 id：`storey.member-count`（显式组 = 该组显式成员数；规则组 = 标高带派生成员数）、`storey.drift-ratio`（层间位移角）、`storey.displacement-ratio`（层位移比）。
- 层位移比：层顶节点水平合位移 `u_i = sqrt(uX²+uY²)`，主值 `max(u_i)/avg(u_i)`；详情另给 X/Y 分向最大/平均/比值（平均 ≤ 1e-12 m 时分向比值为 `null`，主指标直接 skipped）。层顶节点数 `< 2` 或平均 ≤ 1e-12 m 时显式 skipped，**绝不**返回 `1.0` 冒充。
- 含 RSA 的逐分量 min/max **包络组合**缺节点同步相位：位移比按组合名**显式 skipped**，不捏造比值（层间位移角仍按静力均值 + 非负幅值保守上界）。
- 未收敛 / 疑似跳支 / P-Δ 近临界 / 弧长法结果、缺位移、数组长度不符、二维模型（`dofs < 3`）、非法 `attributes.storey`（缺字段 / 非有限 / `height < 0`）、缺层顶/层底节点，都返回 `skipped` + 可操作原因。
- 显式楼层缺层底时**只在同塔**找更低楼层层顶；多塔同标高绝不退回全模型扫描。

## 5. 常见失败与修法

- `storey-group-not-explicit`：目标是规则楼层组（`resolved`）；改用显式编组，或直接改规则组的 `elevation/height` 属性。
- `storey-attributes-invalid`：`elevation` / `height` 不是有限数、`height < 0`、`tower` 为空串或 `order` 非有限；修正数值后重试。
- `storey-group-not-found` / `storey-group-duplicate`：先 `struct.list_storeys` 取真实 id，合并同一组的重复条目。
- `storey-clear-conflict`：同一条既有 `clear:true` 又带标高/层高；只保留一种意图。
- 文档无楼层/无工况：`notes` 会说明原因；先建/指定楼层，再让用户完成求解。
- 模型已锁定（HTTP 写接口 422 `model-locked`）：先请用户在「模型」页解锁；解锁有可用结果时会先确认删除结果，不要绕过锁直接改文档。
- 未安装多高层 Addon：工具与 `/api/struct/multistory/*` 路由都不存在（`/api/tools` 不会列出）；需要时安装官方 Addon 后重拉 `/api/tools`。

## 相关工具（真实名）

`struct.list_storeys`、`struct.set_storey_groups`、`struct.propose_storeys`、`struct.storey_metrics`
