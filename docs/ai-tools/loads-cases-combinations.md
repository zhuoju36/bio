# 荷载、工况与组合：方向、单位与温度 α 缺省链

> 先分清“样式（pattern）→ 工况（case）→ 组合（combination）”三层；AI 能读三层，也能建改删样式/工况/组合，还能查看已登记的自动组合生成器；删除仍被引用的对象会被拒绝。

## 1. 三层对象

- **荷载样式 pattern**：一组荷载本身是什么（恒/活/风/温度…），有 id、名称、kind、`loads` 数组。
- **工况 load case**：引用样式并给参与系数 `factor`；类型决定怎么算（线性/非线性/模态/屈曲/时程/施工阶段）。
- **组合 combination**：给多个工况/样式的系数组合；求解阶段只产工况，查看/验算时按当前
  组合定义**按需合成**（不写回主结果）。
- AI 工具覆盖三层：`struct.add_load_pattern` / `update_load_pattern` / `delete_load_pattern`、`struct.add_load_case` / `update_load_case` / `delete_load_case`、`struct.add_combination` / `update_combination` / `delete_combination`。写前先用 `struct.list_definitions` 确认真实 id / 名字。
- 系数 `factor` 必须有限且非零；`0` 等于不引用，会在结果里静默消失。

## 2. 荷载种类与单位（文档层固定 SI）

| kind | 关键字段 | 单位/说明 |
|---|---|---|
| `nodal` | `joint`（节点 id）+ 全局分量；或 `direction: 'gravity'` + `q`（也接受 `member` + `end` 由服务端换算） | 力 N、力矩 N·m；分量形式至少一个非零；重力形式 q > 0 向下 |
| `line` | `member` + `direction` + `q` / 可选 `q2` | N/m；`q` = i 端集度、`q2` = j 端集度；缺省 q2 = 均布；cable 不支持 q2 |
| `surface` | `member` + `direction` + `q` + 可选 `transfer` | N/m²；`transfer` 按荷载指派导荷目标 / 分布（见 §5.2） |
| `face-pressure` | `member`（solid）+ `face` + `q` | N/m²；正 q 沿该面**外法向**（拉为正） |
| `temperature` | `member` + `dtUniform` / `dtGradient` / `alpha` + 可选 `ignored` | K；负值为降温；`ignored` 见 §5.4 |
| `strain` | `member` + `eps0` 或 `eps` + 可选 `ignored` | 无量纲初始应变；`eps0` 给线性 frame、`eps=[εx,εy,γxy]` 给壳/膜；`ignored` 见 §5.4 |
| `displacement` | `joint`（节点 id）+ 分量 | m / rad；工况级强制位移 |

- **重力方向 `gravity`**：力向量 = `q × (0,0,-1)`，`q > 0` 向下，与 `global-Z`
  （正向 +Z，向下要写负 q）不是别名。点 / 线 / 面三类都支持；温度 / 应变 /
  强制位移 / 面压力没有方向字段，不接受 `gravity`。
- 除 `gravity` 外：全局 Z 向下的荷载为负 Z；弯矩/剪力/轴力正负按单元局部系。
- 结点荷载锚在 **joint id** 上；同一结点多个支座会报冲突，结点荷载本身可叠加。先用 `struct.list_joints` 查 id。

## 3. 方向与派生边界（写之前必须知道）

- 线荷载方向：frame 支持 `local-u` / `local-v` / `local-w` 与 `global-X/Y/Z`、`gravity`；`local-u` 是局部轴向分布（`components[0]`，线性 frame3d 走 `setFrameLoad("x")`，共旋/塑性铰由适配层折算成一致节点力）。`global-*` / `gravity` 由派生层按单元局部轴完整分解（P339），其轴向分量目前仍折算成一致端节点力。
- 悬链线索（cable）：线荷载只接受 `gravity` / `global-X/Y/Z` 的**沿无应力弧长均布全局向量** `[wx,wy,wz]`（N/m），不接受 `local-*` 与 `q2`（内核没有两端集度）；显式线荷载作为比例荷载，自重按 dead load。cable 只能在非线性静力使用。
- `gravity` 线荷载**不再限水平构件**（P286）：派生把世界重力逐单元完整分解 `qx/qy/qz`——横向 qy/qz 进 `ElementLoad`；竖杆 / 斜杆的**轴向分量**折算成**等效端节点力**（一致节点荷载 `F_i=L(2qx1+qx2)/6`、`F_j=L(qx1+2qx2)/6`），写进 IR `forces` 并在 `LoadCase.equivalentLoads` 逐段记录（`kind:'line-axial'`）。这是**静力等效**：节点平衡 / 总荷载一致，但杆件轴向内力分布是近似值（不包含沿杆长连续分布的固定端力）；派生 `warnings` 以 `line-load-gravity-axial-equivalent` 说明。水平杆 qx=0，结果与 P283 逐位一致。`local-u` 显式轴向分布已接通（写 `components[0]` / `ramp[0]`，不自动改写成等效节点力）。
- 面荷载方向都接通：`local-x`/`local-y` 是面内牵引，`local-z` 是法向压力，`global-X`/`global-Y` 按壳局部系完整投影，`global-Z` 只取法向分量（历史语义，竖墙投影为 0 显式失败）；`gravity` 按壳局部系**完整三维投影** `q1/q2/q3`——水平板退化为法向压力（q>0 向下），**竖墙产生面内牵引 q1/q2**（不再因 q3≈0 失败），斜板三个分量都可能非零（`hypot(q1,q2,q3)=q`）。
- **plate / membrane 能力边界不变且显式失败**：`plate`（无膜刚度）投影出非零面内分量 → `surface-load-plate-in-plane-unsupported`；`membrane`（无弯曲刚度）投影出非零法向分量 → `surface-load-membrane-normal-unsupported`。水平板 / 竖墙按行为选对即可（水平板用 plate，竖墙用 membrane / shell）。
- 面荷载方向依赖**角点顺序**：同一块面反转角点顺序会让 `local-y`/`global-Y` 与法向压力反号；写之前确认角点右手序。`gravity` 在两种绕序下都产生物理向下作用（q2/q3 随 e2/e3 反号，世界方向不变）。
- 只导荷虚面支持 `global-Z` / `local-z` / `gravity`，面内牵引会被显式拒绝（虚面没有膜荷载入口）。
- **面荷载导荷（ADR-0077）**：`surface` 可选 `transfer: { target: 'shell' | 'frames' | 'joints', distribution?: 'one-way' | 'two-way' | 'auto' }`。`shell` 要求面参与刚度（`behavior='none'` 选 `shell` 显式拒绝）；`frames` 才接受 `distribution`，`joints` / `shell` 带 `distribution` 会拒绝；几何只接受平面凸 3 / 4 角点，整条边没有框架时该边线荷载折算为角点集中力（不静默丢载）。省略 `transfer` = 旧文档默认（只导荷面 → `frames` + `auto`，其余 → `shell`）。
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
3. `struct.update_load` 用**补丁语义**改一条既有荷载（如只改 `transfer`）；`clear:["transfer"]` 清回旧文档默认；不能改 `kind`（要换类型先删再建）。
4. `struct.remove_load` 按“样式 id + 下标”删除；删除后后面的条目前移，**不要缓存旧下标**。
5. 每次增删改 = 一步撤销；参数错误/样式不存在时整条拒绝、不记步。

### 5.1 线荷载分布形式（q1/q2）

- `q` 是**i 端**集度、`q2` 是**j 端**集度（都沿 `direction` 正向为正）：
  - 均布：只给 `q`（旧写法，逐位兼容），或 `q2 === q`；
  - 三角形：`q: 0, q2: q`（i 端为零）或 `q: q, q2: 0`（j 端为零）；
  - 梯形：`q ≠ q2`。
- 派生把 `q` 写进 IR `components`、`q2` 写进 `ramp`，适配层调用内核
  `setFrameLoad(id, axis, q1, q2)`；方向支持 `local-y` / `local-z` /
  `global-X` / `global-Y` / `global-Z` / `gravity`。全局方向（含 `gravity`）逐单元
  投影到构件局部轴：横向 qy/qz 进 `ElementLoad`，轴向分量按**等效端节点力**
  （IR `equivalentLoads` + `forces`）施加，结果标签会注明"等效"。
- `global-Z` 的正方向是 **+Z**（向下要写负 q）；`gravity` 是"q > 0 向下"的历史
  特例，两者不是别名。局部轴现在支持 `u/v/w`；`local-u` 是轴向分布，线性 frame3d
  有真实轴向入口（`setFrameLoad("x")`），共旋/塑性铰由适配层折算成一致节点力。
- 两端都是 0 会以 `line-load-empty` 显式失败（不造一条全零荷载）。
- 合力 `L(q1+q2)/2`，别把 `q` 当成“整根构件的总力”。

### 5.2 面荷载导荷（`transfer`）

- `transfer.target`：`shell` = 施加在面自身的壳 / 板 / 膜单元；`frames` = 分配到周边框架；`joints` = 按 3 / 4 个角点的一致节点力施加（只产生三向力，不产生节点力矩）。
- `transfer.distribution`：只有 `frames` 接受；`one-way` = 沿面积局部 1 轴（角点 1→2，不能任意旋转），`two-way` = 双向（矩形 45°、三角形形心划分；任意四边形按最近边 / 角平分线推广，精确 SAP 对拍留 P5），`auto` = 旧文档兼容的自动单 / 双向。
- **新写入**的到框架必须显式 `one-way` 或 `two-way`；`auto` 只用于旧文档兼容（原样保留旧文档值时才写）。
- `behavior='none'`（只导荷虚面）不能选 `shell`；`target='shell'` / `'joints'` 带 `distribution` 会被拒绝。
- 省略 `transfer` 时保持旧文档默认；缺边框架会自动折算角点集中力并记录 warning / 信息，不静默丢载。
- 示例：
  - `{"kind":"surface","member":1,"direction":"gravity","q":-10000,"transfer":{"target":"frames","distribution":"two-way"}}`
  - `{"kind":"surface","member":1,"direction":"gravity","q":-10000,"transfer":{"target":"joints"}}`
  - 更新一条既有面荷载的导荷：`struct.update_load { patternId, loadIndex, load:{ transfer:{ target:'frames', distribution:'one-way' } } }`

### 5.3 跨内集中力（自动打断构件）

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

### 5.4 显式忽略温度 / 应变荷载（`ignored`）

- `temperature` / `strain` 荷载可带 `ignored: true`；缺省 / `false` = 正常参与。它表示用户明确不让这条荷载进入任何工况，是写入文档的永久选择；目标能力不匹配的派生期临时跳过见 §5.5。
- 字段仍要合法（数值、成员引用、`ignored` 类型），只有“目标单元 / 分析类型能不能承受”的能力判定被跳过；`ignored` 非布尔或出现在其它荷载种类上会拒绝。
- 文档校验输出 `temperature-load-ignored` / `strain-load-ignored` warning；派生层跳过该荷载。结果不包含它；**「构件设计」页签不再因忽略荷载禁用**，设计验算按其余有效荷载结果进行，校验问题保留少算提示。
- `struct.add_load`：`{"kind":"temperature","member":3,"dtUniform":20,"alpha":1.2e-5,"ignored":true}`。
- `struct.update_load`：`load:{ignored:true}` 设置、`load:{ignored:false}` 或 `clear:["ignored"]` 取消忽略。
- 三角面（线性 `shell3` / 板 / 膜）的温度入口已开放；共旋三角壳仍不支持温度。纯板均匀升温、纯膜梯度仍分别按能力拒绝；确实不需要时再用 `ignored`。
- 不提供自动把 `ignored` 写回文档的批量预检；逐条勾选，取消忽略后重新按正常规则校验与派生。

### 5.5 派生自动忽略目标能力不匹配的温度 / 应变荷载

- 只针对**目标能力不匹配**：只导荷面无派生单元、共旋壳 / 共旋板膜、几何非线性实体（hex8-tl）、纯板均匀升温、纯膜梯度、悬链线索梯度、非支持单元类型等。
- 派生层整条跳过该荷载并产生 warning：`temperature-load-auto-ignored` / `strain-load-auto-ignored`。消息包含工况、样式 id / 名称、`loads` 下标、目标构件和原因。
- **不写文档 `ignored`、不修改文件**：荷载仍在原样式里；修正目标构件或删除该条荷载后重新参与派生。与 §5.4 的显式 `ignored` 并存。
- 数值非法 / 为 0 / 溢出、缺 α、成员不存在、重复荷载、eps0 / eps 形态错误等**数据错误仍硬失败**；不会被自动忽略掩盖。
- 自动忽略的 warning 出现在工作台「校验问题」和模型检查结果中；忽略荷载不再禁用「构件设计」页签，结果页仍可查看。
- 本轮仅温度 / 应变荷载；线、面、节点、体块荷载的同类能力判定暂未自动忽略。

## 6. 样式、工况、组合的定义编辑

### 6.1 荷载样式（`struct.add_load_pattern` / `update_load_pattern` / `delete_load_pattern`）

- 字段：`name`（唯一）、`kind`（dead / live / wind / snow / seismic / temperature / prestress / moving）、
  `selfWeightMultiplier`（无量纲，≥ 0；1 = 按材料密度施加自重，0 / 省略 = 不施加）、`loads`（Load 数组）。
- 更新是**补丁语义**：缺键保持原值；给 `loads` 时是**整体替换**数组（不是逐条合并）。
  只加一条荷载请用 `struct.add_load`，不要重发整个数组。
- 改名会在同一条命令里同步工况顶层 `loads`、施工阶段 `spec.stages[].loads`、时程
  `spec.timeHistoryLoads` 与质量源 `loadPatterns` 里的样式引用（均按名字引用），因此撤销也是一步。
- 删除仍被工况 / 施工阶段 / 时程荷载 / 质量源引用的样式会拒绝并列出引用位置；先解除这些引用，
  不要指望级联删除。

### 6.2 荷载工况（`struct.add_load_case` / `update_load_case` / `delete_load_case`）

- 工况按**名字**识别（没有实体 id）：`name` 是结果、组合、依赖图的键，必须唯一。
- `type` 缺省 `linear-static`，可选 `modal` / `response-spectrum` / `buckling` /
  `time-history` / `nonlinear-static` / `staged-construction` 等；`spec` 必须与 `type` 一致
  （校验器报 `case-spec-type-mismatch`）。未实现类型（moving-load / steady-state / psd / hyperstatic）
  可保存但运行会被显式拒绝。
- **模态工况**（`type:'modal'`）的 `spec`：`{ "type":"modal", "numModes":6, "method":"eigen" }`
  （`numModes` 必填、`method` 为 `'eigen'` / `'ritz'`）。另可选三个子空间迭代收敛参数：
  `tolerance`（正的有限数，缺省 `1e-10`）、`maxIter`（1–10000 的整数，缺省 `100`）、
  `subspaceExtra`（0–1000 的整数，缺省 `8`）。三项都进输入哈希，改任一项会让旧模态 / 反应谱结果过期；
  默认容差与 femrs `ModalOptions::default()` 一致，不会静默放宽。反应谱工况不重复声明这三项，
  继承其所引用 `modalCase` 的参数（包括 RSA 自行内部求模态时）；把三项写到反应谱工况的 spec 上会被校验拒绝
  （不生效，不静默忽略）。`subspace_extra` / `max_iter` 这类 snake_case 写法也会被显式拒绝。旧内核 / 旧 WASM
  不支持这些参数时显式失败，不会静默忽略。
- `loads` 是 `{ pattern: 样式名, factor?: 系数 }` 数组（按**名字**引用，不是 id）；
  `factor` 缺省 1，必须有限且非零。
- **不支持改名**：`update_load_case` 的 `name` 只用于回显，传不同名字会被拒绝；要改名请新建 + 改引用 + 删除旧工况。
- `continuesFrom` 表示继承该工况末态（本工况荷载是增量）；当前端点不支持清除它（缺省字段一律保留），要回到“从零”请新建工况。
- 删除仍被组合或其它工况（continuesFrom / modalCase / referenceCase / fromCase）引用的工况会拒绝并列出引用。

### 6.3 荷载组合（`struct.add_combination` / `update_combination` / `delete_combination`）

- `kind` 是**数学**种类：`linear-add` / `envelope` / `absolute-add` / `srss`；
  不是规范的“基本 / 标准 / 准永久”分类。
- `category` 是可选**规范类别**：`fundamental` / `characteristic` / `frequent` / `quasi-permanent` / `other`；
  缺省 = 未分类（不猜 `other`），`clearCategory:true` 可清回未分类。
- `responseSpectrumRule` 是可选**组合级 RSA 合成规则**（仅含 RSA 来源的 `linear-add` 组合）：
  `linear-sum-abs`（缺省，`R = Σ|fᵢ|·aᵢ`，保持既有 L1 行为）、`srss`（`R = √Σ(|fᵢ|·aᵢ)²`，
  每个 RSA 来源必须只含一个方向；两个方向的权重按用户给的 factors 原样使用）或
  `srss-0.85`（双向 0.85 SRSS：恰好两个 RSA 来源，一个 X 向、一个 Y 向）。
  对 `srss-0.85`，`A=|f_x|·a_x`、`B=|f_y|·a_y`，`R = max(√(A²+(0.85B)²), √(B²+(0.85A)²))`。
  **`factors` 是未折减的方向幅值，0.85 由规则自身施加；两个水平方向必须使用同一基准系数**
  （基准 1.4 应写 `{X:1.4, Y:1.4}`，不要先把 0.85 乘进去写成 `{X:1.4, Y:1.19}`——后者会被
  规则再乘一次 0.85，被显式拒绝）。
  规则只作用于 RSA 幅值半径 `R`，静力 `S` 仍线性叠加并形成 `S ± R` min/max 包络；
  静力组合 / 非 `linear-add` 写该字段是 error。`clearResponseSpectrumRule:true` 可清回缺省。
  多方向 RSA 工况的 `combined` 是 L1 幅值和，不能冒充双向 SRSS：请把方向拆成独立 RSA 工况
  （每工况一个方向）再做 `srss` / `srss-0.85`。对需要方向的 `srss` / `srss-0.85`，来源方向取自
  文档 `spec.directions`；运行时同时核对结果的 `byDirection` 与 `directionalFactors`，两者不一致
  （含 `byDirection` 不完整）时显式拒绝，两者都缺失的旧结果会报 direction-unknown，均需重新求解
  该 RSA 工况，不能靠猜方向继续组合。缺省 L1 组合不要求方向元数据。
- `factors` 是“工况名 → 系数”，至少一项；系数必须有限且非零（0 会在结果里静默消失）。
  `linear-add` 引用非线性 / 时程工况是 error（要用 `continuesFrom` 串联）；`srss` 只对模态 / 反应谱有意义。
- 组合按名字识别，允许改名；改组合不会使工况结果过期，查看时会按当前定义重新合成，旧组合名
  不再可用。没有别的实体引用组合，因此删除无引用守卫。

### 6.3.1 按规范生成组合（`struct.generate_combinations`）

- `struct.generate_combinations { generatorId }` 用**已登记的组合生成器**按当前文档批量生成并写入组合；
  生成器由规范插件提供（例如装配 `bio-plugin-norm-cn` 后的 `gb50068-auto`），本工具不内置任何规范系数。
  生成器 id 先用只读列表 `struct.list_combination_generators` 确认（该列表不写文档）。
- 生成器只读文档里的荷载样式 / 工况，**不触发求解**；与文档已有组合同名的跳过不覆盖；生成器返回
  `problems`（例如缺恒载样式）时**整批拒绝、一条都不写**，错误原文会列出原因与修法。
- 整个生成是**一次可撤销编辑**：成功恰好记 1 步历史（`recorded:true`、`canUndo:true`），一次 `struct.undo`
  即可把本次新增的组合全部撤回；没有新增（全被跳过）时不记历史。
- 返回 `added`（实际写入的组合名，按写入顺序）、`skipped`（跳过项与原因）、`notes`（生成器说明）、
  `staleBefore` / `resultStale`（写入前 / 写入后结果是否过期）。`staleBefore:true` 表示结果在本次写入前
  就已过期，不要把它归因于本次写入；写入后若结果过期，读结果 / 验算前请用户重新求解。
- 写入前先确认当前文档已有该生成器需要的荷载（如恒载样式、对应工况）；生成器缺输入时会整批拒绝，
  不会生成半套组合。

### 6.4 自动组合生成器（`struct.list_combination_generators`，只读）

- `struct.list_combination_generators` 列出当前配置已登记的自动组合生成器（id / 显示名 / 规范 / 版本），只读、不生成、不写文档。
- 空表说明当前配置没有装配提供生成器的规范插件（如 `bio-plugin-norm-cn`），不是“当前模型不需要组合”。
- 自动组合的**写入口是 `struct.generate_combinations`**：生成会新增文档荷载组合，必须与宿主的撤销历史共享（一次 undo 撤回整套）；先拿到生成器 id，再调用该写工具。
- 生成器只产出文档层荷载组合；`gb50068-auto` 当前不含抗震组合与包络，缺口以生成器返回的说明为准，不要把它当作设计包络的全部。
- `gb50068-auto` 已把 `temperature` 样式按可变作用纳入非抗震组合：ψc=0.6、ψq=0.4（GB 50009-2012 第 9.1.3 条）；温度不计入 GE，也不进入抗震基本组合。温度样式仍需各自的单样式工况；T+ / T- 等多个温度样式按独立可变作用处理。

### 6.5 共同约定

- 每次写**恰好记 1 步历史**（失败 / 无变化不记），应用内 Ctrl+Z 与 `struct.undo` 共用同一份历史。
- 写后旧求解结果过期；要读结果/验算前先请用户点击求解。
- 锁定态一律拒绝写（先解锁）。

## 7. 命名反应谱库与工况引用

反应谱的谱数据**不再内联在工况里**：文档顶层 `responseSpectra[]` 是定义库，每条谱有 `id` / `name` / `points[{period, value}]` / `damping` / `unit`（`m/s²` 或 `m`）/ 可选 `description`。反应谱工况写 `spec.spectrumId` 引用它。

- `struct.list_response_spectra`：读谱库（id / 单位 / 阻尼 / 点列 / 被哪些工况引用）。
- `struct.add_response_spectrum`：建一条谱（点列按周期严格升序、谱值 ≥ 0、阻尼 0 ≤ ζ < 1）。
- `struct.update_response_spectrum`：补丁语义；给 `points` 是完整替换。改名安全（工况按 id 引用）。
- `struct.delete_response_spectrum`：仍被工况引用时**拒绝**并点名工况，不级联清空。
- 反应谱工况在 `struct.add_load_case` 的 `spec` 里写 `{ "type":"response-spectrum", "modalCase":"模态", "spectrumId": 3, "combination":"cqc", "damping":0.05 }`。
- 反应谱未显式写 `maxModes` 时继承所引用模态工况的 `numModes`；显式 `maxModes` 才覆盖。
- 当前 v9 文档**不再接受** legacy 内联谱（`spec.spectrum`）：打开时由 v9 校验器报 `case-spectrum-legacy-unsupported`，请把点列搬进命名谱并用 `spectrumId` 引用。缺失的 `spectrumId` 会让派生**显式失败**，不会按空谱继续算。

## 8. 求解与结果

- 求解（用户触发）默认解全部工况；组合在查看/验算时按当前定义按需合成（`caseName` 只调试单个工况，拼错会列出可用名称）。
- 查看/验算时引用了未解工况的组合会显式失败或跳过并记录原因，不要把它当成“已算”。
- 改荷载后旧结果过期，先重算再读结果/验算。

## 相关工具（真实名）

`struct.get_document_sample`、`struct.get_document_stats`、`struct.query_document`、`struct.list_definitions`、`struct.add_load_pattern`、`struct.update_load_pattern`、`struct.delete_load_pattern`、`struct.add_load_case`、`struct.update_load_case`、`struct.delete_load_case`、`struct.add_combination`、`struct.update_combination`、`struct.delete_combination`、`struct.generate_combinations`、`struct.list_response_spectra`、`struct.add_response_spectrum`、`struct.update_response_spectrum`、`struct.delete_response_spectrum`、`struct.get_document`、`struct.list_loads`、`struct.add_load`、`struct.update_load`、`struct.add_span_point_load`、`struct.remove_load`、`struct.get_member`、`struct.list_combination_generators`、`struct.query_result`、`struct.check`
