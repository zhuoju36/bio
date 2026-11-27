# 几何移动：整体平移 vs 节点移动 vs 逐根修改

> 整体移动用 `struct.translate_members`，移动共享节点用 `struct.move_joint`；逐根 `struct.update_member` 只在“确实只改一根、且不共享节点”时使用。

## 1. 三个工具的区别（先选对工具）

| 场景 | 用哪个 | 范围 |
|---|---|---|
| 整个模型平移（如“整体向上 1 m”） | `struct.translate_members`，省略 `ids` | 全部构件几何 + 全部 Link / 刚性连接端点 + 全部孤立节点 |
| 指定一批构件平移 | `struct.translate_members` + `ids` | 只平移这些构件的几何；连接与孤立锚点**不动** |
| 移动一个坐标簇（节点） | `struct.move_joint` | 该坐标上所有引用一起移动 |
| 改一根构件的端点/单个字段 | `struct.update_member` | 只改这一根；共享节点可能被拆开 |

**不要**用逐根 `struct.update_member` 拼整体平移或节点移动：会写出 N 步历史，中途失败会留下半移动模型，且共享节点会裂开。

## 2. 整体平移（最常用）

- 调用 `struct.translate_members` 时**省略 `ids`**，给 `dx` / `dy` / `dz`（米，Z 向上）。
- 例：整个模型向上 1 m → `{ "dx": 0, "dy": 0, "dz": 1 }`。
- 连接、刚性连接、孤立节点会一起平移；如果只给 `ids`，它们不跟着走，可能产生悬空连接。
- 一条命令 = 一步撤销，历史标签是“整体平移模型”。零增量不占撤销步，但仍会校验参数。

## 3. 移动节点（先查坐标，再移动）

1. `struct.list_joints` 查准坐标，确认要移动哪个坐标簇；分页用 `limit` / `offset`。
2. `struct.move_joint` 给 `from`（节点坐标）与 `delta`（平移量），例如
   `{ "from": [0, 0, 4], "delta": [0, 0, 1] }`。
3. 该坐标上的构件端点/角点/顶点、Link、刚性连接、孤立节点**一起**移动；支座与结点荷载锚在构件端，随构件移动。
4. 一条命令 = 一步撤销，历史标签是“移动节点 (x, y, z)”。

## 4. 逐根修改（什么时候才可以）

- 只改一根构件的截面/材料/名称/beta/释放/细分等字段：`struct.update_member`。
- 确实只改一根构件的几何、且其端点是**独享**的（没有其它构件/连接共享）：可以改 `points`。
- 如果端点与其它对象共享，应改用 `struct.move_joint`（移动共享节点）或 `struct.translate_members`（移动整根）。
- 多根构件应用同一补丁用 `struct.update_members`（一次一步历史）；每根坐标不同则不能用它。

## 5. 陷阱清单

- **共享节点**：同一坐标被两根构件引用时，只改一根会拆开节点，求解结果异常或派生 warning。
- **连接与孤立锚点**：`struct.translate_members` 指定 `ids` 时不会移动它们；整体平移才一起走。
- **零长度构件**：移动后新出现零长度构件（或连接锚点悬空）时整条命令拒绝，文档与撤销栈都不变。
- **既有 error 不背锅**：预检只拦“本次移动新引入”的 error；文档原有 error 不会让移动莫名失败。
- **结果过期**：任何几何移动都会让 `inputHash` 变、旧结果过期；引用数值前先 `struct.run`。
- **节点不存在**：`struct.move_joint` 会失败并列出可用坐标；不要换一个猜测坐标重试。
- **坐标容差**：节点按 1e-6 m 匹配；写坐标前先 `struct.list_joints` 拿逐位一致的值。

## 6. 撤销与确认

- 两个移动工具都是 `reversible`：先提案，用户应用后才执行；一条命令只占一步历史。
- 撤销用 `struct.undo`，重做用 `struct.redo`；它们与应用内 Ctrl+Z/Ctrl+Y 共用历史。
- 锁定或求解进行中，移动会被拒绝；先解锁或等求解结束。

## 相关工具（真实名）

`struct.translate_members`、`struct.move_joint`、`struct.list_joints`、`struct.update_member`、`struct.update_members`、`struct.undo`、`struct.redo`、`struct.query_result`、`struct.run`
