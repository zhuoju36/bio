# BiO 结构建模、荷载、支座、阶段与导入导出参考（自动生成，请勿手改）

> 由 `scripts/gen-ai-tools-manual.mjs --emit-skills` 从 `docs/ai-tools/{members-sections-materials,loads-cases-combinations,supports-links-rigidlinks,groups-stages,import-export,material-takeoff,quantity-takeoff}.md` 合并生成。
> 修改领域说明请直接编辑 `docs/ai-tools/*.md` 后运行 `pnpm docs:ai-tools`。

---

<!-- source: docs/ai-tools/members-sections-materials.md -->

# 构件、截面与材料：新建、更新、删除与引用

> 构件是几何与截面/材料的引用；改引用前先读旧值，删除前先看引用。AI 能建改删材料（mat）与四族截面（frame / surface / solid / cable），也能建 frame 构件、面构件、体块（solid）与索（cable）构件；体块与索的几何也按 `joints` 表达。

## 1. 构件长什么样

- `kind` 分五类：`frame`（两点梁柱支撑）、`surface`（面）、`solid`（体块）、`cable`（悬链线索，只受拉，仅非线性静力）、`link`（两点连接，单独见 `supports-links-rigidlinks`）。梁/柱/墙/板是特化角色，不是 kind。
- **当前 v9 的几何身份是 `joints`（joint id 数组）**：frame 2 个、surface 3 / 4 个、solid 4 / 8 个（派生只接通 tet4 / hex8；6 顶点楔形是文档预留）、cable 2 个、link 2 个。文档里没有 `members[].points / corners / vertices` 字段；坐标只存在 `joints[]` 里。
- AI 工具的坐标参数是**创建 / 显示捷径**：`struct.add_member` 的 `points`（2 个端点）、`struct.add_surface_member` / `update_surface_member` 的 `points`（3 / 4 个角点）都由服务端吸附成 joint；**体块与索没有坐标入口**——`struct.add_solid_member` / `add_cable_member` 只收已有 `joints`（顶点 / 两端是结点身份）。`struct.get_document` 与 `struct.get_member` 的构件摘要都返回 **`joints`（joint id）**（`get_member` 另附 `jointCoords`），不再把 `points` / `corners` 当身份。`struct.update_member` 不接受坐标补丁。
- 改几何不再接受坐标补丁：移动 / 旋转 / 复制用 `translate_members` / `move_joint` / `rotate_members` / `copy_members`，或按 joint id 重建。
- 截面与材料用 `sectionId` / `materialId` 引用；引用必须指向当前文档里存在的定义，且**必须同族**（体块只能引用 `solidSections`、索只能引用 `cableSections`）。
- 可选字段：`name`、`prestrain`（索的 ε0，负 = 预张；只有 cable 接受）、`beta`（截面绕杆轴转角）、端部释放、细分段数、面行为、变截面（`taper` + `taperSegments`）、`interiorJoints`（frame 的内部连接点，按沿杆顺序）。面 / 体块 / 索不接受这些 frame 专属字段：给了会显式拒绝（`cable-field-not-applicable` / `solid-field-not-applicable` / `member-*-not-applicable`），不要换字段名硬试。

## 2. 新建（`struct.add_member` / `add_surface_member` / `add_solid_member` / `add_cable_member`）

1. 先 `struct.get_document` 找到可复用的 `sectionId` / `materialId`（摘要只给数量与既有构件引用的 id，不列定义清单）。
2. 给完整构件定义，例如
   `{ "kind": "frame", "points": [[0,0,0],[6,0,0]], "sectionId": 1, "materialId": 1, "name": "梁1" }`。
   两个端点按 1e-6 m 容差复用 / 新建 **joint**，落库是 joint 身份，响应带 `joints`。
3. 也可以直接给 `joints:[i,j]`（先 `struct.add_joint` 建点），走 `POST /api/struct/members` 的当前 joints 入口。
4. `struct.add_member` 只支持 `kind: frame`；面构件用 `struct.add_surface_member`（3 / 4 个角点）；体块用 `struct.add_solid_member`（**4 或 8 个已有 joint**，顶点顺序即内核结点顺序：tet4 基面 1-2-3 + 顶点 4、hex8 底面 1-2-3-4 + 顶面 5-6-7-8；顺序反了会得到负体积、两点重合或共面会退化，写入前就拒绝，不写文档）；索用 `struct.add_cable_member`（**恰好 2 个已有 joint** + 索截面 + 可选 `prestrain`）。
5. 索的 `prestrain` 是均匀初始（无应力）应变 ε0：**负 = 预张**（无应力长度变短、轴力为拉），正值 = 预压（会立即松弛），必须有限且 `> −1`；省略 = 0。预应变是构件级属性，同一根索截面可用于不同张力的索。
6. 成功恰好记 1 步历史（可撤销）；不要为了“多建几根”循环调用到一半停下。

## 3. 更新（`struct.update_member` / `struct.update_members`）

- 补丁语义：**只给要改的字段**，缺键保持原值；可选字段传 `null` 清空。
- 改前先 `struct.get_member` 看旧值与引用（支座/样式荷载/时程荷载），避免改出悬空引用。
- 单根用 `struct.update_member`；多根应用**同一补丁**用 `struct.update_members`（一次一步历史）。
- **几何不在这里改**：补丁字段只有截面 / 材料 / 名称 / beta / 释放 / 细分 / 面行为 / 变截面；给 `points` 或 `joints` 会被 `member-field-unsupported` 拒绝。移动用 `translate_members` / `move_joint` / `rotate_members`。
- 不支持的字段会显式拒绝并列出可用字段（`member-field-unsupported`），不要换字段名硬试。
- 变截面写 `taper:{kind:'linear'|'stepped',stations:[{at:0,sectionId},{at:1,sectionId}]}`（至少 2 个桩号、严格升序、必须精确含 0 与 1）；`taperSegments` 是 1–64 的整数且必须与 taper 同时存在。清除写 `taper:null` 与 `taperSegments:null`，不要删 `sectionId`。
- 把字段改成原值通常不记历史；不要据此判断“调用没生效”。

### 3b. 修改面构件（`struct.update_surface_member`）

- 补丁字段：`points`（3 / 4 个角点，整体替换轮廓，不能只换一个点）、`surfaceSectionId`、`materialId`、`name`、`surface`；缺键保持原值。服务端把角点吸附成 joint，写入后仍以 `joints` 为身份。
- 退化 / 非共面 / 自交同样拒绝且不写文档。
- 改面截面 / 材料 / 行为后旧结果过期，需要重新 `struct.run`。

## 4. 删除（`struct.delete_members`）

- 缺省**自动修正引用**（本次行为变更）：构件级荷载行（线 / 面 / 温度 / 应变 /
  实体面压力）与时程荷载行一并删除，构件侧的编组成员关系随之消失——响应里的
  `cascaded` 列出顺带删了什么（`patternLoads` / `timeSeriesLoads` / `groups` / `notes`），
  不会因为“仍有引用”而拒绝。
- `cascade:false` 才是显式拒绝模式：任一引用存在就整批拒绝并列出引用方，
  供“先看清单、用户确认后再删”的对话框使用；零写入、不占撤销步。
- 删前用 `struct.get_member` 看会连带影响什么；删除后旧结果过期。
- 支座是节点属性（ADR-0057）：删构件不会删支座，也不会把它算作构件引用。
- 删构件时，本次新产生、不再被任何构件（含 Link / 内部连接点）引用、且没有支座 / 刚性连接 / 名称 / 局部坐标系的 joint 会在同一条命令里清理；已有的孤立节点（点画锚点）保留。被清理节点上的节点荷载与编组 `jointIds` 一并剥离，不留下悬空引用。

## 5. 常见错误码与修法

| 错误码 | 含义 | 下一步 |
|---|---|---|
| `member-section-missing` | 截面 id 不在当前文档 | 用现有构件引用的 sectionId，或请用户建截面 |
| `section-kind-mismatch` | 构件引用了另一族截面（体块 → 非 solid、索 → 非 cable、面 → 非 surface…） | 换对应族截面：solid 用 `add_section(category:"solid")`、cable 用 `category:"cable"`；索只认索截面 |
| `member-material-missing` | 材料 id 不存在 | 同上，换有效 materialId |
| `member-section-invalid` / `member-material-invalid` | 不是正整数 | 用正整数 id，不要传 0/字符串 |
| `section-kind-surface-used-by-frame` | 面截面给了框架构件 | 换框架截面；面构件用面截面 |
| `member-degenerate` | 零长度构件（两端重合） | 给不同坐标；检查平移/节点移动是否造成端点重合 |
| `member-joints-missing` | 构件没有 `joints`（当前几何唯一来源） | 用 `joints:[id...]` 或坐标创建入口；不要写 `points/corners/vertices` 字段 |
| `member-joints-count-invalid` | `joints` 个数与 kind 不符（frame 2 / surface 3 或 4 / solid 4 或 8 / cable 2 / link 2；文档层虽预留 6 顶点楔形，派生未接通，AI 体块工具只收 4 / 8） | 按 kind 补足或删掉多余 joint；个数决定派生单元类型 |
| `member-joint-missing` / `member-joint-invalid` | 引用的 joint 不存在 / id 非法 | 先 `struct.get_member` 或 `struct.add_joint` 拿有效 id，不要猜 |
| `member-joints-duplicate` | 同一条构件里重复引用同一个 joint（体块会得到零体积单元） | 每个顶点 / 端点用不同 joint；不要用同一个 id 表达两点 |
| `member-vertices-degenerate` | 体块顶点共面 / 共线 / 重合，或顺序反了（有符号体积为负） | 按右手法则重排：tet4 基面 1-2-3 自顶点 4 看逆时针；hex8 底面 1-2-3-4 逆时针、顶面 5-6-7-8 与底面一一对应 |
| `member-vertices-duplicate` | 体块两个顶点在结点容差（1e-6 m）内重合 | 每个顶点用不同 joint / 不同坐标；重复顶点会派生成退化单元 |
| `cable-prestrain-invalid` / `cable-prestrain-out-of-range` | 索的 `prestrain` 不是有限数 / `≤ −1`（无应力长度 ≤ 0） | 给有限且 `> −1` 的 ε0（预张取 −0.001 ~ −0.01）；NaN 在工具参数校验层先被拒 |
| `cable-field-not-applicable` | 索带了 frame 专属字段（`segments` / `beta` / `plasticHinge` / `surface` / `interiorJoints` / `stiffness`） | 删除这些字段：索只受拉，不传递弯矩 / 扭矩 / 剪力；要按梁柱算请改 frame |
| `solid-field-not-applicable` | 体块带了 `beta` / `offsets` / 释放 / 分段 / 塑性铰 / 变截面等框架字段 | 删除；体块朝向由顶点（joints）顺序表达 |
| `member-interior-joint-not-on-member` | frame 的内部连接点不在杆轴上 | 把该 joint 移到杆轴直线上，或删掉 `interiorJoints` 引用 |
| `member-corners-missing` | 面构件缺 3 / 4 个角点 | 用 `struct.add_surface_member` / `update_surface_member` 给 `points` |
| `member-corners-duplicate` | 两个角点落在同一节点容差（1e-6 m）内 | 换位置；不要重复点同一个点 |
| `member-corners-degenerate` | 角点共线 / 面积 0（相对阈值 1e-12×最长边²） | 重选不共线的 3 / 4 个角点 |
| `member-corners-non-planar` | 四角面平面度超限：**建模** `\|e1·e3\| > 5e-10`（创建 / 改角点直接拒绝）；文档校验里 `shell` 超 1e-9 只 warning、`plate` / `membrane` 超 1e-9 是 error | 放到同一工作平面；曲面壳不在支持范围。既有翘曲壳仍可打开 / 求解，纯板膜会被派生 / 内核拒绝 |
| `member-corners-self-intersecting` | 四角面自交（蝴蝶结）；Q4 面积 / 法向互相抵消 | 按周边顺序重排角点 |
| `member-corners-extreme-angle`（warning） | 相邻边夹角 < 1° 或 > 179°（尖角 / 近共线） | 拉开角点或改用三角面；不阻断建模 / 求解，但结果可信度低 |
| `member-corners-extreme-edge-ratio`（warning） | 最长边 / 最短边 > 1e4 | 把长条面拆成多块；不阻断，但刚度矩阵条件数差 |
| `member-section-thickness-missing` | 面截面没有正厚度 | 给面截面补 `params.thickness`，或改用 `behavior:none` |
| `member-field-unsupported` | 补丁里有不支持的字段 | 按报错列出的可用字段改 |
| `member-release-invalid` | 端部释放自由度非法 | 只用 ux/uy/uz/rx/ry/rz |
| `id-invalid` / `ids-invalid` | 构件 id 非法/空数组/重复 | 用正整数、非空、去重 |
| `definition-in-use` | 删除仍被构件引用的截面 / 材料 / 样式 / 工况 | 先把引用改走（截面只按同族构件计引用：索截面只看索构件）；不要指望级联 |
| `model-locked` | 锁定态写 | 先解锁再写，不要重试 |

## 6. 材料定义（`struct.add_material` / `struct.update_material` / `struct.delete_material`）

- 字段单位一律 SI：`E` / `fy` / `hardening` 是 **Pa**，`density` 是 kg/m³，`alphaT` 是 1/K，`nu` 无量纲；界面才按 MPa / mm 换算。
- `kind` 只接受 `concrete` / `steel` / `composite`；名称在文档内必须唯一（重名等于构件引用无法区分）。
- `E` 必填且为正；`nu` ∈ (0, 0.5)；`density` / `alphaT` / `fy` 给出时必须为正（`hardening ≥ 0`）。
- 更新是**补丁语义**：只给要改的字段，缺键保持原值；可选物理量用 `clear: ["nu","density",…]` 清空，不要传 0 假装清空。
- 删除仍被构件引用的材料会**拒绝**并给出引用数；先 `struct.update_member` 把那些构件的 `materialId` 改走，不要指望级联。
- 先用 `struct.list_definitions`（`kind:"material"`）拿真实 id，别猜。

## 7. 截面定义（`struct.add_section` / `struct.update_section` / `struct.delete_section`）

- 四族**不混用**，`category` 决定必填字段：
  - `frame`：`shape` + 形状参数 + `materialId`（自动造 uniform 单 part）；组合截面给 `kind:"composite"` + `parts` + `compositeType`（SRC / CFST）。
  - `surface`：`thickness`（米）+ `materialId`（自动造边长 = 厚度的单 rect part，或直接给 `parts`）。
  - `solid`：只有 `materialId`（体块没有 A / I / 厚度，刚度只由材料 E / ν 与顶点几何决定）。
  - `cable`：`materialId` + `area`（**m²**，必须 > 0；界面按 mm² / cm² 输入，存储换算成 m²）。索截面没有 I / J / parts / thickness。
- 尺寸单位是**米**（`b:0.3` = 300 mm），参数键由 `shape` 决定：
  `rect` b/h、`circle` d、`ring` d/t、`h` h/b/tw/tf、`box` b/h/t、
  `tee` bf/tf/h/tw、`channel` h/b/tw/tf、`angle` a/b/t、`zed` h/b/tw/tf。
- 工字型 `shape:"I"` 有六个尺寸：`height`、`flangeWidth`（上翼缘宽）、`flangeThickness`（上翼缘厚）、
  `webThickness`、`bottomFlangeWidth`、`bottomFlangeThickness`；上下翼缘可不同，
  **省略下翼缘两项 = 同上翼缘**（对称 I）。六尺寸必须满足 `flangeWidth ≥ webThickness`、
  `bottomFlangeWidth ≥ webThickness`、`height − flangeThickness − bottomFlangeThickness > 0`。
- 参数键与必填项以工具 schema 的说明为准（来自派生层同一份形状注册表）；未知键会显式拒绝，不要臆造 `t_w`。
- 更新是**改一条已有定义**（`category` 必须与它同族，不能跨族改）：框架截面换形状时要同时给完整尺寸；面截面改 `thickness`；体块只改 `materialId`；**索截面只改 `materialId` / `area`**（缺键保持原值）。
- 删除仍被**同族构件**引用的截面会拒绝并给引用数与引用名（框架截面只看框架构件、面截面只看面构件、体块截面只看体块构件、**索截面只看索构件**）；先把那些构件的 `sectionId` 改走。
- 改截面尺寸会让引用构件的刚度与结果失效，改完重新 `struct.run`。
- 列表用 `struct.list_definitions`：`kind` 取 `frame-section` / `surface-section` / `solid-section` / `cable-section`；索截面带 `materialId` 与 `area`（m²）。

## 8. 与求解/验算的关系

- 任何影响求解的字段变化都会让旧结果过期；改完要重新 `struct.run` 再读结果。
- 截面/材料的物理参数变化同样进 `inputHash`；不要拿旧结果配新截面汇报。
- 改完跑 `struct.check` 时若结果过期会失败，先重算。

## 相关工具（真实名）

`struct.list_definitions`、`struct.add_material`、`struct.update_material`、`struct.delete_material`、`struct.add_section`、`struct.update_section`、`struct.delete_section`、`struct.get_document`、`struct.get_member`、`struct.list_joints`、`struct.add_joint`、`struct.add_member`、`struct.add_surface_member`、`struct.add_solid_member`、`struct.add_cable_member`、`struct.update_member`、`struct.update_members`、`struct.update_surface_member`、`struct.delete_members`、`struct.run`、`struct.check`、`struct.query_result`

---

<!-- source: docs/ai-tools/loads-cases-combinations.md -->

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
- 改名会在同一条命令里同步工况里的样式引用（按名字引用），因此撤销也是一步。
- 删除仍被工况引用的样式会拒绝并给引用数与工况名；先改工况的 `loads`，不要指望级联。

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

- `struct.list_combination_generators` 列出当前 profile 已登记的自动组合生成器（id / 显示名 / 规范 / 版本），只读、不生成、不写文档。
- 空表说明当前 profile 没有装配提供生成器的规范插件（如 `bio-plugin-norm-cn`），不是“当前模型不需要组合”。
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

---

<!-- source: docs/ai-tools/supports-links-rigidlinks.md -->

# 支座、连接与刚性连接：自由度掩码与实体边界

> 当前 v10 文档里节点是持久实体：支座锚在 **joint id**、结点荷载锚 joint、Link / 刚性连接两端也按 joint id；Link 另有属性库 `linkProperties`（局部轴 / 落地 / 本构），先查引用再写，一次调用一步 undo。

## 1. 支座 Support

- **锚在 joint id**（`{joint, preset}`）；节点是持久身份，构件移动 / 删除后支座仍锚在同一个节点，不会悬空。
- `preset` 是工程意图（fixed/pinned/roller/spring/one-way/custom…）；`fixed` 是 6 位掩码，位序 `uX,uY,uZ,θX,θY,θZ`（bit0=uX … bit5=θZ），`0b111111` = 固接。
- 掩码缺省时由 `preset` 解析；**给了就必须与 preset 一致**，否则 `support-mask-preset-mismatch`。`custom` 没有默认映射，必须给非空掩码（`support-custom-mask-missing` / `support-custom-empty`）。
- 弹簧支座给 6 个刚度分量（N/m、N·m/rad）；`preset:'spring'` 时必须给，且不能与固定掩码冲突（`support-springs-conflict`）。
- **沉降是模型级基线**：所有工况共用；要按工况指定位移请用荷载里的强制位移，工况值**覆盖**模型级沉降（不是相加）。向下沉降写负值（全局 Z 向上）。
- 局部轴 `axes`：三行必须是右手单位正交基，分别报 `support-axes-*`；纯板/纯膜与用户局部轴互斥（`support-axes-plate-membrane-unsupported`，内核自动局部基）。
- 预设只表达掩码，不是非线性接触；`one-way` 也只是竖向约束掩码。

## 2. 连接 Link（v10：属性库 / 局部轴 / 落地）

- 两端是 **joint id**（`joints:[i,j]`，先用 `struct.list_joints` 查）；顺序有意义：内核 `Δ = u₂ − u₁`。
- **刚度来源二选一**：`linkPropertyId` 引用 `linkProperties` 里的 Link 属性（v10 规范方式），
  或 `stiffness` 6 个**全局坐标**对角刚度（N/m / N·m/rad，`0` = 该分量不连接，六个全 0 报
  `link-stiffness-all-zero`）。两者至少给一个；并存时以 `linkPropertyId` 为准，`stiffness` 被忽略并给
  warning `member-link-property-stiffness-ignored`（不升硬错误）。
- **落地 Link**：`linkGround:true` 时 `joints` 只给 1 个 joint（该 joint 是 i 端、j 端接地）；
  1 个 joint 没有 `linkGround:true` 会被拒绝，2 个 joint 带 `linkGround:true` 也会被拒绝。
- **局部轴**：`linkAxes` 给 `{x:[x,y,z], y:[x,y,z]}` 两个非零、不平行方向向量（零长 / 落地 Link 用）；
  `beta` 是绕局部 1 轴的转角（弧度，90° 写 1.5707963267948966）。
- 线性简写 `stiffness` 不承受分布荷载、无质量、无阻尼；只压/只拉、摩擦、滞回、隔震、质量 /
  P-Delta 等请用 `linkPropertyId` 引用 Link 属性库（见 §4.4）。
- 大刚度冒充刚接会恶化条件数：真正刚接请共用节点或刚性连接。
- 两端落在同一个节点时是自连接（`link-self-connection`），刚度贡献为零。
- 连接参与编组，但**不参与施工阶段**（阶段只激活构件）。

## 3. 刚性连接 RigidLink（MPC）

- 两端是 **joint id**：`masterJoint` = master、`slaveJoint` = slave（slave 自由度 = master 同名自由度）。
- 6 位掩码同支座位序；**省略时**：任一端落在体块上 → 3 个平动（`0b111`），否则 6 个自由度。
- **实体-框架只能平动**：实体没有转动刚度，掩码含转动位不传弯矩，文档校验给 warning `rigid-link-solid-rotation-not-transferred`。
- `masterJoint` 与 `slaveJoint` 是同一个节点是自连接（直接拒绝）；两端必须是已存在的 joint。
- 框架-实体平动刚接需要两个节点：让框架端点与实体顶点**错开大于 1e-6 m**（如 1 mm），再用刚性连接绑定。
- MPC 只支持线性静力类路径；非线性/模态/屈曲/时程/阶段会显式拒绝（`rigid-link-analysis-unsupported`）。

## 4. AI 工具面：节点、支座、Link、刚性连接都能写

所有写工具都是 `reversible`：一条调用 = 恰好一步历史，失败（校验拒绝 / 引用保护 /
锁定）不改文档、不占撤销步；成功摘要返回实体 `id`，节点 / 连接 / 刚性连接
同时返回 `joint` / `joints`（持久身份）与派生 warning。**先读再写**：joint id 用
`struct.list_joints` 的 `id`、`struct.get_member` 的 `joints` 或 `struct.add_joint`
的返回值取，实体 id 用 `struct.get_document` 查，不要猜。

### 4.1 节点（joint）

| 工具 | 行为 |
|---|---|
| `struct.add_joint` | 新建节点并返回 **joint id**；同一坐标（1 µm 容差）/ 构件端点会**复用已有节点身份**，不产生重复节点。节点是当前 v9 文档实体：可以画构件、建 Link、作为支座 / 荷载锚点；没被任何对象引用时就是孤立节点。 |
| `struct.delete_joint` / `struct.delete_joints` | 按 **joint id** 删除一个 / 批量删除节点。缺省**自动修正引用**：节点荷载 / 强制位移行、编组节点成员、刚性连接（整条）、时程荷载行随节点删除，响应 `cascaded` 列出明细；构件端点 / 内部连接点（含 Link）仍整条拒绝并列出引用方。`cascade:false` 时才“有引用就拒绝”。批量 = 一次调用 / 一步撤销。 |

节点是持久实体（有 id）：之后的构件、支座、结点荷载、编组节点成员、Link / 刚性连接
都按 **joint id** 引用；坐标只用于建点。`struct.move_joint` 移动的是 joint，
引用它的对象一起移动。

### 4.2 结点支座 Support（结点属性，ADR-0057）

支座**不是独立实体**：它是结点的一个属性 `joints[].support`，没有支座 id，也没有
`add_support` / `update_support` / `delete_support` 三个旧工具。

| 工具 | 行为 |
|---|---|
| `struct.set_joint_support` | 在 **joint id** 上设 / 换支座（`{"joint":3,"support":{"preset":"fixed"}}`）；输出 `id` 是 joint id。`remove:true` 移除该结点的支座（`support` 与 `remove` 不能同时给）。 |
| `struct.set_joint_csys` | 设置 / 清除结点的局部坐标系（`{"joint":3,"csys":{"x":[...],"y":[...],"z":[...]}}`）；`remove:true` 回到全局轴。 |
| `struct.set_joint_mass` | 设置 / 清除结点的**附加集中质量**（`{"joint":3,"mass":[mX,mY,mZ,rX,rY,rZ]}`，kg / kg·m²）；6 个有限非负数、至少一个非零；`remove:true` 清除。对全部模态 / 时程 / 反应谱工况生效，不再属于质量源。 |
| `struct.join_joints` | 把 source 节点并入 target（保留 target 的 id / 坐标），所有引用一次改指；合并会引入问题的（零长度构件、两套支座 / 局部系、刚性连接两端变同一点）整条拒绝。 |
| `struct.split_joint` | 把一个共享节点拆成两个同坐标身份；**原节点保留支座 / 局部坐标系、新节点不继承**（响应 note 会说明）。 |
| `struct.rename_joint` | 设置 / 清除结点的**显示名称**（`{"joint":3,"name":"柱顶"}`；空串 = 清除）。名称不参与计算、不影响引用，**不让结果过期**（与上面两个工具不同）。 |

- `preset` 与 `fixed` 是两套真相：掩码省略时由 preset 解析；**给了就必须与 preset
  一致**（`custom` 例外，必须显式给非空组合）。`preset:'spring'` 必须给 6 个刚度。
- 弹簧刚度 6 个分量：前 3 个 N/m、后 3 个 N·m/rad；**0 = 该分量不约束**，不是无穷大。
- `settlement` 是**模型级沉降/偏置**（m、rad）：所有工况共用，工况里的强制位移
  **覆盖**它（不是相加）；向下沉降写负值（全局 Z 向上）。
- 局部坐标系 `csys` 三行必须是右手单位正交基；给出后该结点上**支座分量 / 节点荷载
  分量 / 强制位移分量**都按这个局部系解释；`direction:"gravity"` 恒全局。
- **换锚点**：支座挂在结点上；把支座挪到另一个结点 = 在目标结点 `set_joint_support`，
  再对源结点 `set_joint_support` + `remove:true`（两步、各一步撤销）。
- 附加质量是结点属性 `joints[].mass`（与支座 / 弹簧并列）：设备 / 水箱直接写这里，
  **不要**再在质量源里找 `addedMasses`（旧字段会被显式拒绝）。静力 / 屈曲不消费它。
- 工具 DSL 表达不了 `null`：清除用显式 `remove:true`（HTTP 端点用 `support:null` / `csys:null`）。

### 4.3 连接 Link（v10：linkPropertyId / 局部轴 / 落地）

| 工具 | 行为 |
|---|---|
| `struct.add_link` | `joints` + `linkPropertyId`（引用 `struct.list_link_properties` 的真实 id）或 `stiffness` 兼容简写；可选 `beta` / `linkAxes`；`linkGround:true` 时 `joints` 只给 1 个（j 端接地）。输出带 `joints` / `member`。 |
| `struct.update_link` | 补丁式改 name / joints / stiffness / linkPropertyId / beta / linkAxes / linkGround；`clear:["name","stiffness","linkPropertyId","beta","linkAxes","linkGround"]` 清可选字段。 |
| `struct.delete_link` | 按 id 删除；不被其它实体引用，无级联。 |

- 刚度 0 = 该分量不连接；六个全 0 拒绝（`link-stiffness-all-zero`），负值拒绝。
- 同时给 `linkPropertyId` 与 `stiffness` 时以属性为准并给 warning；清掉唯一属性 / 刚度会被
  `link-stiffness-required` 拒绝。改 `linkGround` / `joints` 时必须保证 1 joint ↔ linkGround=true、
  2 joints ↔ 无 linkGround。
- 端点悬空时文档仍自洽，但成功响应带 `warnings`（`link-dangling-endpoint`）——
  **当场转告用户**，不要等求解报 `MATRIX_SINGULAR`。
- 两端是同一个 joint 是自连接（允许，但派生给 warning）；无质量、不产生自重、不参与施工阶段。

### 4.4 Link 属性库（v10 / ADR-0100）

| 工具 | 行为 |
|---|---|
| `struct.list_link_properties` | 只读列出 `linkProperties`（id / name / type / directions / 参数）；写 Link 或改属性前先查真实 id。 |
| `struct.add_link_property` | 新建一条 Link 属性（`linkProperty`：name / type / directions / mass / coupledStiffness…）；id 自动生成 `linkprop-<N>`，name 唯一，定义过 v10 校验器；恰好一步历史。 |
| `struct.update_link_property` | 补丁式修改顶层字段（省略保持原值；`directions` 给出时整体替换）；`clear` 清 `mass/weight/rotInertia/defLength/defArea/pDelta/directions/coupledStiffness/coupledDamping/frequencyDependent`；id 不变。 |
| `struct.delete_link_property` | 按 id 删除；仍被 Link 的 `linkPropertyId` 引用时**拒绝**并列出引用构件（先改这些构件）。 |

- 12 种类型：`linear` / `coupled-linear` / `multi-linear-elastic` / `multi-linear-plastic` / `gap` / `hook` /
  `damper` / `plastic-wen` / `rubber-isolator` / `high-damping-rubber-isolator` / `friction-isolator` /
  `tc-friction-isolator`。
- 方向键是 `U1/U2/U3/R1/R2/R3`；每个方向必须给 `effectiveStiffness`（线性分析用），
  非线性分析用 `stiffness` / `curve` / `opening` / `yieldStrength` / `damping` / `radius` 等；
  `fixed:true` 表示该自由度相对变形固结（不是把刚度设成大数）。
- `directions` 至少一个方向（`coupled-linear` 可用 `coupledStiffness` 36 个数 × 6×6 对称矩阵）。
  `frequencyDependent` 给 `frequencies`（Hz 升序）+ 每频率 36 元素 `stiffness` / `damping`。
- 属性被 Link 引用后改它会让这些 Link 的结果失效；删除属性前先用 `struct.get_member` /
  `struct.list_link_properties` 确认引用。

### 4.5 刚性连接 RigidLink（MPC）

| 工具 | 行为 |
|---|---|
| `struct.add_rigid_link` | `masterJoint` / `slaveJoint` + 6 位 `dofs` 掩码；省略 = 自动（实体端→3 平动，否则 6 自由度）。 |
| `struct.update_rigid_link` | 补丁式改 name / masterJoint / slaveJoint / dofs；`clear:["dofs"]` 回到自动。 |
| `struct.delete_rigid_link` | 按 id 删除；不被其它实体引用，无级联。 |

- 两端必须是**已存在的 joint**；两端同节点是自连接，直接拒绝。
- 实体-框架只能平动：实体没有转动刚度，掩码含转动位不传弯矩（warning
  `rigid-link-solid-rotation-not-transferred`）。要做“错开两节点”的刚接，间距必须
  大于结点容差（如 1 mm）。
- MPC 只支持线性静力类路径；非线性/模态/屈曲/时程/阶段会显式拒绝。

## 5. 引用保护与失败修法

- **删除节点前**：`struct.list_joints` 看 `members` / `rigidLinks` / `groups` / `supports` /
  `nodalLoads`。缺省自动修正非构件引用；构件端点 / 内部连接点仍会拒绝（构件不能
  没有节点），按依赖顺序删：先删 Link / 刚性连接，再移动或删除构件，最后删节点。
  需要“先看清单再决定”时给 `cascade:false`，得到 409 + 逐条引用。
- **删除支座/Link/刚性连接前**：用一个只读工具确认 id 还在（`struct.get_document`），
  不要根据上一次响应缓存 id；删除未知 id 返回领域错误、不改文档。
- **失败不要连续重试同一个坏调用**：读 `{ ok:false, error }` 里的字段级原因，修正后
  再试；同一个坏参数重试三次不会变好。
- 支座预设与掩码、Link 刚度、刚性连接自连接这类错误都是**领域拒绝**：文档与撤销栈
  都没有变化，不需要“先撤销再修”。

## 6. 锁定与求解进行中

- 模型锁定期间：几何移动返回 422 `model-locked`（与 groups/dxf-apply 同约定）；
  构件 / 支座 / 连接 / 节点写工具一律被拒绝；只读与求解不受影响。
- 求解进行中写操作被拒绝（`solve-in-progress`）；不要反复重试，先等求解结束或停止求解。
- 解锁路径：工作台锁定按钮或 `POST /api/struct/lock`；AI 无解锁工具，只能提示用户。

## 相关工具（真实名）

`struct.get_document`、`struct.list_joints`、`struct.get_member`、`struct.query_result`、
`struct.add_joint`、`struct.delete_joint`、`struct.move_joint`、
`struct.set_joint_support`、`struct.set_joint_csys`、`struct.set_joint_mass`、`struct.rename_joint`、
`struct.join_joints`、`struct.split_joint`、
`struct.add_link`、`struct.update_link`、`struct.delete_link`、
`struct.list_link_properties`、`struct.add_link_property`、`struct.update_link_property`、`struct.delete_link_property`、
`struct.add_rigid_link`、`struct.update_rigid_link`、`struct.delete_rigid_link`、
`struct.undo`、`struct.redo`

---

<!-- source: docs/ai-tools/groups-stages.md -->

# 编组与施工阶段：显式集合与只激活构件

> 编组是显式集合（构件 id、连接 id、节点 **joint id**）；施工阶段按组展开时只激活构件，含连接/节点成员的组会被拒绝。AI 能增改删编组与编辑阶段。

## 1. 编组是什么

- `membership: 'explicit'` 是用户显式选择的集合；`resolved` 是特化插件按规则派生的集合，**不能当显式集合用**。
- 构件成员存对象侧 `groupIds`；连接（`members[kind:'link']`）成员同样存 `groupIds`；节点成员存**组侧 `jointIds`**（joint id 数组；当前 v9 的节点是持久实体）。
- **文档的 Group 对象没有 `memberIds` / `memberCount` 字段。** 不要用 `len(group.memberIds)` 或 `group.memberCount` 判断成员数：这样读永远是 0 / 不存在。构件成员应从 `doc.members[].groupIds` 反查，节点成员看 `group.jointIds`；直接调用 `struct.list_groups` 可获得权威的三类计数。
- 组 id 是正整数；删组时在同一条命令里清掉构件/连接上的该组，并丢弃组侧 `jointIds`（一步撤销全恢复）。
- `jointIds` 去重、**升序**；引用不存在的 joint 报 `group-joint-missing`（error，几何改动不能留下悬空身份）。
- 变截面/细分/双向板导荷在派生期插值的中间结点不在文档 `joints` 里，不能被组引用。

## 2. 成员语义与计数

- 组的成员总数 = 构件 + 连接 + 节点；界面上要分类显示，不能只报一个数。
- 组内节点成员是 **joint id**，不再是坐标；坐标只用于显示。
- 把组从 `explicit` 改成 `resolved` 时，若仍有构件/连接/节点成员会显式拒绝，并给出三类计数与清空路径。

## 3. 编组的增改删与成员（AI 工具）

- **写前先读** `struct.list_groups`：给出每个组的 id / 名称 / `membership` / 父组 / 三类成员计数与 `jointIds`，以及每条施工阶段工况的阶段计划。不要凭名字猜 id，也不要把组名当 id 传。
- `struct.add_group`：新建显式编组，可同时加入三类成员——`memberIds`（构件）、`linkIds`（连接）、`jointIds`（节点 id 数组；joint id 用 `struct.list_joints` 的 `id`、`struct.get_member` 的 `joints` 或 `struct.add_joint` 的返回取）。建组 + 加成员是**一个用户动作**：一条命令、一步撤销。
- `struct.update_group`：补丁语义，只给要改的键（`name` / `kind` / `parentId` / `order` / `attributes` / `jointIds`）；`clear` 清空可选字段。**成环被拒绝**（把组挂到自己的子组下，store 报错并指出关系）。`membership` 不可改：显式与派生是两套语义。
- `struct.assign_group`：成员关系加入 / 移出（`mode: add | remove`），三类成员可同时给，一步撤销；对象本身不会被删除。至少要给一类，否则拒绝且不占用撤销步。
- `struct.delete_group`：删组保留构件 / 连接，只解除关联；仍有子组时拒绝（先移走子组）；**仍被施工阶段按组引用时拒绝**（`group-in-use-by-stage`，否则阶段会留下悬空引用、静默少装构件——先用 `struct.update_stage` 去掉引用）。
- 所有写工具都是 `reversible`、失败零写入、每次恰好一步应用内历史（`struct.undo` / Ctrl+Z 同一份栈）。

## 4. 施工阶段按组

- 阶段字段 `activateGroups` / `deactivateGroups` 写的是**显式编组 id**；与手写 `activates` / `deactivates` **取并集**，去重升序，文档里不展开成员。
- 展开发生在派生期：按当前文档的 `membership:'explicit'` 组展开成构件 id；组改了，下一次派生自然跟着变。
- 阶段只激活**构件**。引用含连接或节点成员的组 → 显式拒绝 `stage-group-non-member-references`，消息点名组名与三类计数，并给改法：拆出只含构件的组，或改用构件 id。
- 组不存在 → `stage-group-missing`；`resolved` 组 → `stage-group-not-explicit`；空组 → `stage-group-empty`。
- 阶段只支持 **2 结点杆系单元**（框架/桁架/索）；壳/实体组在派生前置拒绝 `stage-group-non-2node`，并给替代（改组分步 / 一次成型 / 等壳实体阶段化）。
- 同一阶段激活与拆除同一构件 → `stage-member-both`；跨阶段重复激活 → `stage-member-duplicate`；拆除未激活成员 → `stage-deactivate-inactive-member`。
- 阶段带 `deactivateGroups`（拆除）当前内核不支持（`case-stage-deactivation-not-implemented`）；不要用“近似不激活”替代。
- 首个阶段必须为空 → `stage-first-empty`；阶段自重不能凭空加到未激活构件（`stage-selfweight-no-members`）。

## 5. 编辑施工阶段（AI 工具）

- 阶段属于一条 `staged-construction` **工况**的 `spec.stages`，没有实体 id；按**阶段名**寻址（名字是阶段结果的键，同一工况内唯一）。
- `struct.add_stage`：在阶段序列末尾追加一个阶段，`stage` 可给 `name` / `activates` / `deactivates` / `activateGroups` / `deactivateGroups` / `loads`。文档还没有施工阶段工况时**顺带创建**一条（`caseName` 可命名，缺省“施工阶段”）。
- `struct.update_stage`：按 `stageName` 打补丁，省略的键保持原值；数组与 `loads` 一旦给出就是完整替换（空数组 = 清空）。改名不能与同工况其它阶段重名。
- `struct.delete_stage`：按 `stageName` 删除；**拒绝删最后一个阶段**（空阶段序列会让派生显式失败 `staged-empty`）——要取消阶段化请删除整条施工阶段工况。
- 写前对**候选文档**跑完整文档校验，只有本次编辑新增的 error 才拒绝；未知组 / resolved 组 / 空组 / 含连接或节点引用的组、构件不存在、跨阶段重复激活、阶段重名、首阶段为空都在这里拦住。失败零写入、不记历史。
- 一条施工阶段工况的阶段序列是唯一缓存槽；文档出现多条 `staged-construction` 时显式拒绝，用 `caseName` 指定改哪一条。

## 6. AI 工具面能做什么

- 读：`struct.list_groups`（编组 + 阶段计划）、`struct.get_document` 的 `counts.groups` 与 `cases` 清单。
- 编组写：`struct.add_group` / `struct.update_group` / `struct.delete_group` / `struct.assign_group`（构件 / 连接 / 节点引用）。
- 阶段写：`struct.add_stage` / `struct.update_stage` / `struct.delete_stage`。
- 算：用户触发**阶段化求解**后，返回阶段数、阶段哈希、每阶段累计最大位移/反力/弯矩/轴力、新增激活构件数与警告。
- 解释拒绝：把 `stage-group-non-member-references` 等错误码翻译成“哪个组、含几构件/几连接/几节点、怎么改”。

## 7. 检查清单（阶段求解失败时）

1. 组是否存在、是否 `explicit`、是否为空。
2. 组里是否混入连接或节点引用（阶段只认构件）。
3. 组内是否有壳/实体构件（当前阶段化只支持 2 结点杆系）。
4. 是否有拆除动作或跨阶段重复激活。
5. 通过后仍失败：看阶段化求解的错误与警告，不要把一次性求解结果冒充阶段结果（两者都由用户触发）。

## 相关工具（真实名）

`struct.list_groups`、`struct.add_group`、`struct.update_group`、`struct.delete_group`、`struct.assign_group`、`struct.add_stage`、`struct.update_stage`、`struct.delete_stage`、`struct.get_document`、`struct.list_joints`、`struct.check`

---

<!-- source: docs/ai-tools/import-export.md -->

# 导入导出与项目文件：新建/保存/打开、DXF、CSV 与单位

> 新建/打开/保存项目与 CSV 导出有 AI 工具；DXF 导入导出目前走工作台或 HTTP 端点。写盘类操作不可撤销，必须用户确认。

## 1. 新建磁盘项目（`struct.create_workspace`）

- 在**工作区根目录**下创建一个子目录并写入空白 `project.json`——与界面「文件 → 新建项目」同一条实现（`POST /api/workspace/create`）。
- 参数：`name`（项目目录名，≤80 字符，不许路径分隔符 / 隐藏名）、`parent`（相对根目录的父路径，**必须已存在**，缺省=根）、`root`（工作区根 id，缺省=default）。
- 返回 `workspace`（形如 `default:项目名`）、`path`、`projectFile` 与 `rootId`；**不会自动打开**，下一步用 `struct.open({workspace})`。
- 不可撤销（创建磁盘目录），需要用户确认；AI 面板不会自动应用。同名目录、非法名、父目录不存在、根不存在都在 `mkdir` 之前拒绝，失败不留下半成品目录。
- AI 工具面**没有删除项目**的能力：不要承诺"建错了可以撤销"，让用户在文件管理器里确认后自行删除。

## 2. 项目打开（`struct.open`）

- 参数是**工作区 id**：磁盘项目形如 `default:项目A`、`work:子目录/项目`；演示夹具直接用名字（如 `portal-frame`）。完整列表见 `/api/workspaces`。
- 打开会**整份替换当前文档**，并清空撤销/重做历史与当前求解结果（不跨项目撤销）。
- 打开**只接受 v9**（joints 一等实体，材料/截面对象化）：v8 及更早版本显式报 `format-version-unsupported`，不再自动迁移；打开后按 v9 语义编辑（几何 / 支座 / 荷载锚 joint id）。
- 当前项目有未保存修改时**拒绝打开**，除非显式 `discard:true`——这是服务端第二道闸门，不能靠客户端弹窗代替。
- 求解进行中拒绝打开；不可撤销，需要用户确认。
- 不知道项目 id 时先问用户或读 `/api/workspaces`，不要猜。

## 3. 项目保存（`struct.save`）

- 把**当前打开的项目**写回它在磁盘上的 `project.json`：同目录临时文件 + rename 原子写，只动自己的文件。
- 前置：当前文档必须来自磁盘工作区项目（id 形如 `default:项目名`）；演示夹具/外部打开的文件没有可保存路径，会返回可操作错误。
- 返回相对路径、保存时间、字节数与回读磁盘算出的 SHA-256；求解进行中拒绝保存。
- 不可撤销（覆盖磁盘旧内容），必须用户确认。保存不改变 `inputHash`，结果不会因保存过期。

## 4. CSV 导出（`struct.export_results` / `struct.export_model`）

- `struct.export_results`：把当前**未过期**结果导出为 CSV（BOM + CRLF + 12 位有效数字），按结果类型分三种口径：
  - **静态工况 / 静力组合**：位移 / 端力 / 反力 / 平衡四张表（行为不变）。
  - **独立反应谱（RSA）工况**：反应谱信息（方法、阻尼、模态数、质量参与比、周期范围、方向系数、警告）、方向摘要、结点位移幅值、局部端力幅值、支座反力幅值。所有幅值列都标明“幅值、无符号”，不含方向/相位；没有逐模端力/反力能力时在 `# 说明` 写清省略原因，**不按 0 补**。幅值结果不计算平衡。
  - **含 RSA 的 `linear-add` 组合**：逐分量 `min` / `max` / `governing` 包络表（位移、端力、反力），并给出分项来源与公式。`min = S − R`、`max = S + R`；`governing` 逐分量取 `|min|` 与 `|max|` 较大者（相等取 `max`），不代表单一时刻。**不套用普通静力组合的四表，也不出平衡表**。
  - **包络不完整时拒答**：`omissions` 非空，或缺 min/max/governing 任一支、缺位移/端力/反力、数组长度与模型自由度不一致、端力布局对不上，返回 `envelope-incomplete`；不会截断、不会补 0，也不会把 `governing` 冒充当普通静力组合。
  - 前置：已打开磁盘项目、有未过期结果；多工况未指定 `case` 会拒绝并给可用列表——不要替用户猜工况。
- `struct.export_model`：把当前模型导出为三张表（位置 / 构件 / 荷载），编号与结果表一一对应。
- `path` 相对**当前项目目录**：不允许绝对路径、`..`、反斜杠、隐藏目录；父目录必须已存在；不能覆盖 `project.json`。
- 省略 `path` 时写 `results-<时间戳>.csv` / `model-<时间戳>.csv`。
- 导出结果**不导出旧数值**：结果过期就失败，请用户先点击求解。
- 不可撤销（可能覆盖同名文件），必须用户确认。

## 5. DXF 导入导出（工作台/HTTP，不在 AI 工具面）

- 导入端点：`POST /api/struct/import-dxf`，两步 **preview → apply**；`apply` 会重新计算，不信任客户端上一次预览。
- 导入前把候选文档跑校验：有 error 就 422 并列出问题，**一个字节都不写**；通过后用一次编辑包住，一步撤销。
- 导入规则：图纸单位默认 `mm`（国内结构图惯例），端点吸附容差默认 1 mm（0.001 m），整圆默认离散 16 段，图层名不区分大小写。
- 导出端点：`POST /api/struct/export-dxf`；`units` 可用 `m`（默认，模型单位）或 `mm`（坐标 ×1000）；空模型/无可表达几何返回 422 `dxf-nothing-to-export`，并给 skipped 原因。
- 导出是只读命令：锁定态也能导出，不占撤销栈。
- DXF 解析依赖 draft-rs 的 WASM 产物；未配置时返回 503 并说明怎么构建/怎么配，不是模型问题。

## 6. 单位

- 文档层固定 **SI**：长度 m、力 N、应力/模量 Pa、质量 kg、时间 s；工具参数与返回值一律 SI。
- 界面/对话框可能按工程单位显示（kN、mm 等），AI 汇报时统一换算回 SI 并标单位。
- DXF 导入按图纸单位换算成 m；导出 `mm` 只是坐标放大，不改变模型。

## 7. 常见拒绝与下一步

| 现象 | 原因 | 下一步 |
|---|---|---|
| 新建被拒 | 同名目录 / 非法名 / 父目录不存在 / 根不存在 | 按错误给出的字段修正；父目录要先用文件浏览器建好 |
| 打开被拒 | 当前项目有未保存修改 | 先 `struct.save`，或确认丢弃后 `discard:true` |
| 保存被拒 | 不是磁盘项目 / 求解中 | 打开工作区项目；等求解结束 |
| 导出结果被拒 | 没结果 / 结果过期 / 多工况未指定 case / 包络不完整 | 请用户先求解；指定 `case`；包络按 `envelope-incomplete` 的原因补全或重新求解 |
| 路径被拒 | 绝对路径 / `..` / 父目录不存在 / 指向 project.json | 用相对路径并先建父目录 |
| DXF 503 | WASM 产物缺失或路径配置错 | 按错误提示构建/配置，不要重试 |

## 相关工具（真实名）

`struct.create_workspace`、`struct.open`、`struct.save`、`struct.export_results`、`struct.export_model`、`struct.query_result`、`struct.get_document`、`struct.validate`

---

<!-- source: docs/ai-tools/material-takeoff.md -->

# 结构材料统计（材料表）：按材料汇总、按构件明细与 CSV 导出

> 材料统计是当前结构项目文档的**只读派生**：按截面 `parts[].materialId` 统计已建模的 frame / surface / solid / cable 材料体积（m³）与质量（t），不写回文档、不要求先求解；未建模的钢筋配料、模板、连接件与造价不纳入，缺截面/材料/重度/非法几何进结构化 skipped。

## 1. 什么时候用

- 用户问“这个模型用了多少混凝土/钢材”“按材料列出体积/质量”“按层或按组看材料量”“导出材料表 CSV”时使用。
- 这是**默认内置**能力（`@building-in-one/bio-plugin-struct-material-takeoff` 随 `struct` 套件提供）；不需要安装多高层 Addon，也不要求先求解。
- 界面入口在 Ribbon「构件设计 → 材料 → 材料统计…」（不放在按结果状态启用的「结果」页；有项目文档即可打开）。
- 材料表不是求解结果，也不反推配筋/验算结果；不要为了材料表调用 `struct.run`。

## 2. 三个工具怎么选

1. **`struct.material_takeoff`**（read）：按材料汇总（材料名称/种类、体积、质量、贡献构件数），同时返回 `skipped`（未统计/警告）与 `meta`（来源 revision/hash、生成时间、单位、纳入/排除口径）。支持按构件种类、材料种类、截面、单个组过滤。
2. **`struct.material_takeoff_detail`**（read）：构件 × 材料 part 明细（构件 id/名称、种类、截面/规格、part、材料、长度/面积、体积/质量、组）。参数支持同样过滤与 `limit`（缺省 200、上限 5000）；返回 `total` / `truncated`，完整导出用导出工具。
3. **`struct.export_material_takeoff`**（irreversible，L2 项目操作）：把 `view: "summary" | "details"` 当前视图导出为 CSV（BOM + CRLF + RFC 4180 转义，含过滤条件/范围/未统计数元数据）。需要 L2 项目受控权限并逐次确认；`path` 相对当前项目目录，沿用项目文件写入规则（禁止绝对路径 / `..` / 反斜杠 / 隐藏目录，父目录必须存在，不能覆盖 `project.json`，单文件上限 256 KB；可覆盖同名文件）；省略 `path` 时写到 `material-takeoff-<view>-<时间戳>.csv`。

## 3. 口径与常见坑

- **计入**：具有有效截面的 `frame` / `surface` / `solid` / `cable`；`link` 是连接刚度抽象，不计入材料。面 `surface.behavior="none"` 只要面截面/材料有效照常计入。
- **组合截面**：按 `parts[].materialId` 分别计真实几何面积（SRC / CFST 不会用换算截面或参考材料替代）；同一构件会为多个材料各贡献一次，因此各材料构件数之和不必等于总构件数。
- **杆件几何**：按实际长度 × 截面各 part 真实面积；变截面（`taper`）按桩号间实际截面分布积分（`stepped` 取区间下侧桩号截面；`linear` 只支持与现有派生一致的 `rect` / `circle` / `circle-tube` / `rect-tube` / `I` / `box` 同形状同材料 part，`tee` / `channel` / `angle` / `zed` / `rebar-layer` 等线性变截面显式 skipped）；`interiorJoints` / `segments` / `taperSegments` 只是分析离散，**不重复计数**。
- **面截面**：必须恰好 1 个 `rect` / `circle` part；多 part 或其它形状显式 skipped，不能把同一块面面积重复计入。
- **`general` 等效截面**：`general` part 只有显式 `A/I/J` 等等效力学特性、没有真实材料轮廓，任何入口（均匀 / 组合 / 变截面 / 面）都显式 skipped（`section-part-equivalent-unsupported`，`partial:false`），不能按等效面积乘长度计入。
- **质量单位**：以文档 `material.elastic.density`（kN/m³）为唯一来源，`质量(t) = 体积(m³) × 重度(kN/m³) ÷ 9.80665`；重度缺失/非法时体积仍计入、`massAvailable=false` 且质量不可用，并进入 `skipped`（`severity:"warning"`, `partial:true`）；`density=0` 合法且质量为 0。
- **过滤与组**：过滤条件同时作用于汇总、明细与未统计列表，汇总由同一份过滤后明细聚合；组过滤只按**单个** `groupId` 或“全部”，成员可属于多个组但不会按组过滤重复计数。楼层只是通用编组的一种用法，工具不依赖 `attributes.storey`。
- **未统计不是 0**：缺 `sectionId`/截面族不匹配/截面 `parts` 缺失/part 缺材料/材料不存在/截面几何或构件几何非法等都会出现在 `skipped`（带 `code`、构件与原因）；不要把这些构件当成 0 材料，先按原因补定义或修几何再重查。常见码：`member-section-missing`、`section-not-found`、`section-kind-mismatch`、`material-not-found`、`section-part-invalid`、`section-part-geometry-invalid`、`section-part-equivalent-unsupported`、`taper-section-unsupported`、`member-geometry-invalid`、`member-joint-not-found`、`material-density-missing` / `material-density-invalid`。
- **不纳入首版**：完整钢筋配料表（根数/下料长度/箍筋表）、模板、脚手架、连接件/节点板/螺栓/焊缝、防火防腐、施工损耗、材料价格/造价、建筑方案体块/IFC/BIM 装饰材料；也不从求解、验算或配筋结果反推数量。范围说明随 `meta.scope` 返回。
- **需要更多细节时**：先 `struct.material_takeoff_detail` 定位到构件与 part，再到 `struct.get_member` / `struct.get_document` 查看构件定义；修改模型后材料表需重新调用（不缓存为文档真值）。

## 相关工具（真实名）

- `struct.material_takeoff` — 按材料汇总（体积/质量/贡献构件数），返回未统计项、范围与过滤 facets。
- `struct.material_takeoff_detail` — 按构件 × 材料 part 展开明细，支持过滤与 `limit` 上限。
- `struct.export_material_takeoff` — 把汇总或明细导出为 CSV 写入当前项目目录（L2，需确认）。

---

<!-- source: docs/ai-tools/quantity-takeoff.md -->

# 结构工程量统计：按编组查看内外表面积、体积、重量与质量

> 工程量是当前结构项目文档的只读派生：按所选编组的成员统计构件内/外表面积（m²）、体积（m³）、重量（kN）与质量（t），不写回文档、不要求先求解；组合截面暂不计算表面积并显式进入 skipped。

## 1. 什么时候用

- 用户问“按组/楼层统计工程量”“这根梁的内外表面积、体积和重量”“导出工程量明细 CSV”时使用。
- 这是**默认内置**能力（`@building-in-one/bio-plugin-struct-quantity-takeoff` 随 `struct` 套件提供），不需要安装多高层 Addon，也不要求先求解。
- 界面入口在独立的 Ribbon「工程量」页签 →「工程量统计…」；对话框是非模态的，可按组筛选并切换“按组汇总 / 按构件明细”。
- 工程量不是求解结果，不要为了统计调用 `struct.run`。

## 2. 三个工具怎么选

1. **`struct.quantity_takeoff`**（read）：按组汇总每组（或 `groupId` 指定的组）的构件数、外表面积、内表面积、体积、重量与质量，同时返回当前范围 `totals`、`skipped`、`meta` 与 `facets.groups`。`groupId` 省略表示全部构件。
2. **`struct.quantity_takeoff_detail`**（read）：逐构件明细，含构件 id/名称/种类、截面/材料、长度、内外表面积、体积、重量、质量与所属组。`groupId` 可选，`limit` 缺省 200、上限 5000；返回 `total` / `truncated`。完整导出用 `struct.export_quantity_takeoff`。
3. **`struct.export_quantity_takeoff`**（irreversible，L2 项目操作）：把 `view: "summary" | "details"` 导出为 CSV（BOM + CRLF + RFC 4180），含组过滤、口径与 skipped 数元数据。需要 L2 项目权限并逐次确认；`path` 相对当前项目目录，沿用项目文件写入规则（禁止绝对路径 / `..` / 反斜杠 / 隐藏目录，父目录必须存在，不能覆盖 `project.json`，单文件上限 256KB；可覆盖同名文件）；省略时写入 `quantity-takeoff-<view>-<时间戳>.csv`。

## 3. 口径与常见坑

- **计入范围**：`frame` / `surface` / `solid` / `cable`；`link` 是连接刚度抽象，不计入。
- **杆件（frame）**：外表面积 = 截面外轮廓周长 × 实际长度；内表面积 = 封闭空心截面（`circle-tube` / `rect-tube` / `box`）内轮廓周长 × 实际长度，实心与开口截面（rect / circle / I / tee / channel / angle / zed / rebar-layer）内表面积为 0。杆件/索表面积是**侧表面**，不含端面（端盖）；相邻构件接触面不扣除。
- **变截面**：`linear` 取各桩号间两端周长平均值积分（支持形状的周长对插值参数为一次函数，精确），`stepped` 取区间下侧桩号周长；`interiorJoints` / `segments` / `taperSegments` 只是分析离散，不重复计数。线性变截面的支持形状与材料统计一致：rect / circle / circle-tube / rect-tube / I / box。
- **面（surface）**：按有厚度板体，外表面积 = 2 × 平面面积 + `thickness` × 平面轮廓周长，内表面积 = 0；平面面积与材料统计同口径（Newell 面积）。
- **体块（solid）**：外表面积 = 全部外表面面积（tet4 的 4 个三角面；hex8 的 6 个四边形按 1-2-3 + 1-3-4 三角化），内表面积 = 0。
- **索（cable）**：`cableSections` 只给面积，按圆形截面反推周长 `2·√(π·A)` 再乘长度作为外表面积，内表面积 = 0。
- **组合截面（多 part）**：外表面积需要 part 并集的边界轮廓，不能把各 part 周长相加（会把内部接合面算成外表面），因此本版 `outerSurfaceArea` / `innerSurfaceArea` 为 `null`、`surfaceAreaAvailable:false` 并进入 `skipped`（`quantity-surface-unavailable`，`severity:"warning"`、`partial:true`）；体积、重量、质量仍按材料 part 计入。
- **体积 / 重量 / 质量**：直接复用结构材料统计（ADR-0086）同一份派生结果。`重量(kN) = 体积(m³) × elastic.density(kN/m³)`；`质量(t) = 重量(kN) ÷ 9.80665`。重度缺失/非法时体积仍保留、重量与质量不可用；`density=0` 合法且重量/质量为 0。重量是物理重度对应的 kN，不是荷载组合设计值。
- **组（group）**：只接受当前文档 `groups` 中的单个正整数 `groupId`，成员取构件 `groupIds` 的并集并去重；不解析 `attributes.storey`，不依赖多高层 Addon。未选组时 `summary` 的每个组行可以重叠，**不能跨组直接相加**；`totals` 是当前范围（全部或选中组）内构件的去重合计。
- **不可用不是 0**：缺 `sectionId` / 未知截面 / 截面族不匹配 / 缺材料 / 非法几何会沿用材料统计的 `skipped`（如 `section-not-found`、`material-not-found`、`member-geometry-invalid`）；组合截面表面积缺失则是 `quantity-surface-unavailable`。先按原因修模型或补定义再重查。
- **不纳入**：连接件/节点板/螺栓/焊缝、钢筋配料表、模板、脚手架、防火防腐、施工损耗、造价、建筑方案体块/IFC/BIM 装饰材料；也不从求解/验算/配筋结果反推。
- **刷新**：结果不缓存为文档真值；修改模型后重新调用或刷新界面。

## 4. 典型调用

- 先 `struct.quantity_takeoff`（可带 `groupId`）看每组小计、当前范围合计与 skipped；再用 `struct.quantity_takeoff_detail` 定位具体构件。
- 需要完整明细或离线表格时，确认后调用 `struct.export_quantity_takeoff`，`view` 必填（`summary` 按组汇总 / `details` 按构件明细）。
- 若工具返回 `quantity-takeoff-filter-invalid`，先确认 `groupId` 是当前文档 `groups` 里的正整数（`facets.groups` 或 `struct.get_document` 可查），或省略表示全部。

## 相关工具（真实名）

- `struct.quantity_takeoff` — 按组汇总内外表面积、体积、重量与质量，并返回当前范围合计与未统计项。
- `struct.quantity_takeoff_detail` — 逐构件明细，支持 `groupId` 与 `limit` 截断。
- `struct.export_quantity_takeoff` — 把汇总或明细 CSV 写入当前项目目录（L2，需逐次确认）。
