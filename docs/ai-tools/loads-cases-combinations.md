# 荷载、工况与组合：方向、单位与温度 α 缺省链

> 先分清“样式（pattern）→ 工况（case）→ 组合（combination）”三层；AI 能读三层、能增删样式里的荷载，不能建改工况/组合。

## 1. 三层对象

- **荷载样式 pattern**：一组荷载本身是什么（恒/活/风/温度…），有 id、名称、kind、`loads` 数组。
- **工况 load case**：引用样式并给参与系数 `factor`；类型决定怎么算（线性/非线性/模态/屈曲/时程/施工阶段）。
- **组合 combination**：给多个工况/样式的系数组合；求解时与工况一起出结果。
- 当前工具面**没有建改工况/组合**的工具；用工作台或 HTTP。AI 可读 `struct.get_document` 的 `cases`/`combinations` 清单。
- 系数 `factor` 必须有限且非零；`0` 等于不引用，会在结果里静默消失。

## 2. 荷载种类与单位（文档层固定 SI）

| kind | 关键字段 | 单位/说明 |
|---|---|---|
| `nodal` | `member` + `end` + 全局分量 | 力 N、力矩 N·m；至少一个分量非零 |
| `line` | `member` + `direction` + `q` / 可选 `q2` | N/m；`q` = i 端集度、`q2` = j 端集度；缺省 q2 = 均布 |
| `surface` | `member` + `direction` + `q` | N/m²；面荷载集度 |
| `face-pressure` | `member`（solid）+ `face` + `q` | N/m²；正 q 沿该面**外法向**（拉为正） |
| `temperature` | `member` + `dtUniform` / `dtGradient` / `alpha` | K；负值为降温 |
| `strain` | `member` + `eps0` | 无量纲初始应变；只支持线性 frame |
| `displacement` | `member` + `end` + 分量 | m / rad；工况级强制位移 |

- 向下荷载为负 Z；弯矩/剪力/轴力正负按单元局部系。
- 结点荷载锚在**构件端**（member + end），不锚裸坐标；同一结点多条声明会报冲突。同一结点施荷优先选 member id 最小的端点。

## 3. 方向与派生边界（写之前必须知道）

- 线荷载只接通 `local-x` / `local-y` / `local-z`；`global-*` 会被派生显式拒绝。frame3d 适配层只支持 `local-y` / `local-z`，`local-x` 在 IR 校验被拒。
- 面荷载六个方向都接通：`local-x`/`local-y` 是面内牵引，`local-z` 是法向压力，`global-X`/`global-Y` 按壳局部系完整投影，`global-Z` 只取法向分量。
- 面荷载方向依赖**角点顺序**：同一块面反转角点顺序会让 `local-y`/`global-Y` 与法向压力反号；写之前确认角点右手序。
- 只导荷虚面只支持 `global-Z` / `local-z`，面内牵引会被显式拒绝。
- 未知/未支持的方向组合必须显式失败，不允许静默丢弃——少一组荷载的结果会“看起来正常”却偏小。

## 4. 温度荷载与 α 缺省链

- `alpha` 缺省链：**荷载显式 α → 构件材料 `alphaT` → 显式失败**（不猜 0）。两者都给时以荷载显式值为准，派生会给覆盖 warning。
- `dtGradient` 方向：frame 沿截面局部 +z（需截面高度），壳沿板厚法向；正值表示 +z/法向正侧更热。
- 截面相对单元轴转过一个角（`beta + principalAngle ≠ 0`）时温度梯度被显式拒绝。
- 同一工况里同一单元只能有一条温度荷载（覆盖语义）；重复会失败，要求先合并。
- 工况系数乘到 `dtUniform`/`dtGradient` 上，**不乘 `alpha`**；负系数等于整体反向。
- 线性实体只支持均匀升温，梯度显式拒绝；`hex8-tl` 没有温度入口；共旋板/膜任何温度都拒绝。
- 材料缺 `alphaT` 且荷载没给 α 时，文档校验报 `temperature-alpha-missing`，文档不可分析。

## 5. 增删荷载（按样式 id + 下标寻址）

1. `struct.list_loads` 拿当前 `patternId` 与每条荷载的 `loadIndex`。
2. `struct.add_load` 在指定样式末尾追加一条，返回新的 `loadIndex`。
3. `struct.remove_load` 按“样式 id + 下标”删除；删除后后面的条目前移，**不要缓存旧下标**。
4. 每次增删 = 一步撤销；参数错误/样式不存在时整条拒绝、不记步。

### 5.1 线荷载分布形式（q1/q2）

- `q` 是**i 端**集度、`q2` 是**j 端**集度（都沿 `direction` 正向为正）：
  - 均布：只给 `q`（旧写法，逐位兼容），或 `q2 === q`；
  - 三角形：`q: 0, q2: q`（i 端为零）或 `q: q, q2: 0`（j 端为零）；
  - 梯形：`q ≠ q2`。
- 派生把 `q` 写进 IR `components`、`q2` 写进 `ramp`，适配层调用内核
  `setFrameLoad(id, axis, q1, q2)`；方向仍只支持 `local-y` / `local-z`。
- 两端都是 0 会以 `line-load-empty` 显式失败（不造一条全零荷载）。
- 合力 `L(q1+q2)/2`，别把 `q` 当成“整根构件的总力”。

## 5.2 跨内集中力（自动打断构件）

- 内核 `frame3d` 没有单元内点荷载，`struct.add_span_point_load` 用**产品变通**：
  在位置 `at`（0–1，i→j 比例）处**打断构件**，再用节点荷载表达集中力。
- **打断 + 荷载同一条命令 = 一步撤销**；返回 `split` / `created` / `reused` 与
  新构件 id（`newMemberIds`）。
- 位置正好在端点（容差内）→ 不打断，直接端部节点荷载；位置已有节点
  （相邻构件端点 / 之前打断过）→ 复用该节点、不再打断。
- 只支持叠加：既有节点荷载没有 id，覆盖会删掉同一节点上手加的其它分量。
- 变截面 `taper` / `segments > 1` / 非框架构件 → 整批显式拒绝（不做部分写入）。
- 打断后原 j 端的支座 / 节点荷载 / 强制位移改锚第二段 j 端；线荷载按位置线性
  拆分（均布保持、梯形保持）；编组与施工阶段同时包含两段。
- 位置用比例而不是距离：不同构件杆长不同，距离换比例请自己按目标构件 L 算。

## 6. 求解与结果

- `struct.run` 默认解全部工况与组合；`caseName` 只调试单个工况，拼错会列出可用名称。
- 引用了未解工况的组合会被跳过并如实记录，不要把它当成“已算”。
- 改荷载后旧结果过期，先重算再读结果/验算。

## 相关工具（真实名）

`struct.get_document`、`struct.list_loads`、`struct.add_load`、`struct.add_span_point_load`、`struct.remove_load`、`struct.get_member`、`struct.run`、`struct.query_result`、`struct.check`
