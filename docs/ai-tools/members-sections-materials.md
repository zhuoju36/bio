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
