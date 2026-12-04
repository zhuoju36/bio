# 构件、截面与材料：新建、更新、删除与引用

> 构件是几何与截面/材料的引用；改引用前先读旧值，删除前先看引用。AI 能建改删材料/截面定义、frame 构件与面构件（三角面 / 四角面）；体块仍需在工作台或导入。

## 1. 构件长什么样

- `kind` 分四类：`frame`（两点梁柱支撑）、`surface`（面）、`solid`（体块）、`link`（两点连接，单独见 `supports-links-rigidlinks`）。梁/柱/墙/板是特化角色，不是 kind。
- **v7 的几何身份是 `joints`（joint id 数组）**：frame 2 个、surface 3 / 4 个、solid 4 / 6 / 8 个、link 2 个。文档里没有 `members[].points / corners / vertices` 字段；坐标只存在 `joints[]` 里。
- AI 工具的坐标参数是**创建 / 显示捷径**：`struct.add_member` 的 `points`（2 个端点）、`struct.add_surface_member` / `update_surface_member` 的 `points`（3 / 4 个角点）都由服务端吸附成 joint；`struct.get_document` 与 `struct.get_member` 的构件摘要都返回 **`joints`（joint id）**（`get_member` 另附 `jointCoords`），不再把 `points` / `corners` 当身份。`struct.update_member` 不接受坐标补丁。
- 改几何不再接受坐标补丁：移动 / 旋转 / 复制用 `translate_members` / `move_joint` / `rotate_members` / `copy_members`，或按 joint id 重建。
- 截面与材料用 `sectionId` / `materialId` 正整数引用；引用必须指向当前文档里存在的定义。
- 可选字段：`name`、`beta`（截面绕杆轴转角）、端部释放、细分段数、面行为、变截面（`taper` + `taperSegments`）、`interiorJoints`（frame 的内部连接点，按沿杆顺序）。变截面只对 frame 有意义，与 `sectionId` 同时给出时以 taper 为准（校验器给 warning，引用不删除）。

## 2. 新建（`struct.add_member` / `struct.add_surface_member`）

1. 先 `struct.get_document` 找到可复用的 `sectionId` / `materialId`（摘要只给数量与既有构件引用的 id，不列定义清单）。
2. 给完整构件定义，例如
   `{ "kind": "frame", "points": [[0,0,0],[6,0,0]], "sectionId": 1, "materialId": 1, "name": "梁1" }`。
   两个端点按 1e-6 m 容差复用 / 新建 **joint**，落库是 joint 身份，响应带 `joints`。
3. 也可以直接给 `joints:[i,j]`（先 `struct.add_joint` 建点），走 `POST /api/struct/members` 的 v7 分支。
4. `struct.add_member` 只支持 `kind: frame`；面构件用 `struct.add_surface_member`（3 / 4 个角点）；体块仍需在工作台建或走导入。
5. 成功恰好记 1 步历史（可撤销）；不要为了“多建几根”循环调用到一半停下。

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

## 5. 常见错误码与修法

| 错误码 | 含义 | 下一步 |
|---|---|---|
| `member-section-missing` | 截面 id 不在当前文档 | 用现有构件引用的 sectionId，或请用户建截面 |
| `member-material-missing` | 材料 id 不存在 | 同上，换有效 materialId |
| `member-section-invalid` / `member-material-invalid` | 不是正整数 | 用正整数 id，不要传 0/字符串 |
| `section-kind-surface-used-by-frame` | 面截面给了框架构件 | 换框架截面；面构件用面截面 |
| `member-degenerate` | 零长度构件（两端重合） | 给不同坐标；检查平移/节点移动是否造成端点重合 |
| `member-joints-missing` | 构件没有 `joints`（v7 几何唯一来源） | 用 `joints:[id...]` 或坐标创建入口；不要写 `points/corners/vertices` 字段 |
| `member-joints-count-invalid` | `joints` 个数与 kind 不符（frame 2 / surface 3 或 4 / solid 4 / 6 / 8 / link 2） | 按 kind 补足或删掉多余 joint；个数决定派生单元类型 |
| `member-joint-missing` / `member-joint-invalid` | 引用的 joint 不存在 / id 非法 | 先 `struct.get_member` 或 `struct.add_joint` 拿有效 id，不要猜 |
| `member-interior-joint-not-on-member` | frame 的内部连接点不在杆轴上 | 把该 joint 移到杆轴直线上，或删掉 `interiorJoints` 引用 |
| `member-corners-missing` | 面构件缺 3 / 4 个角点 | 用 `struct.add_surface_member` / `update_surface_member` 给 `points` |
| `member-corners-duplicate` | 两个角点落在同一节点容差（1e-6 m）内 | 换位置；不要重复点同一个点 |
| `member-corners-degenerate` | 角点共线 / 面积 0（相对阈值 1e-12×最长边²） | 重选不共线的 3 / 4 个角点 |
| `member-corners-non-planar` | 四角面平面度超限：**建模** `\|e1·e3\| > 5e-10`（创建 / 改角点直接拒绝）；文档校验里 `shell` 超 1e-9 只 warning、`plate` / `membrane` 超 1e-9 是 error | 放到同一工作平面；曲面壳不在支持范围。既有翘曲壳仍可打开 / 求解，纯板膜会被派生 / 内核拒绝 |
| `member-corners-self-intersecting` | 四角面自交（蝴蝶结）；Q4 面积 / 法向互相抵消 | 按周边顺序重排角点 |
| `member-corners-extreme-angle`（warning） | 相邻边夹角 < 1° 或 > 179°（尖角 / 近共线） | 拉开角点或改用三角面；不阻断建模 / 求解，但结果可信度低 |
| `member-corners-extreme-edge-ratio`（warning） | 最长边 / 最短边 > 1e4 | 把长条面拆成多块；不阻断，但刚度矩阵条件数差 |
| `member-section-thickness-missing` | 面截面没有正厚度 | 给面截面补 `params.thickness`，或改用 `behavior:none` |
| `member-corners-triangle-behavior-unsupported` | 三角面选了只导荷 | 三角面只用 shell / plate / membrane，或补成四角面 |
| `member-field-unsupported` | 补丁里有不支持的字段 | 按报错列出的可用字段改 |
| `member-release-invalid` | 端部释放自由度非法 | 只用 ux/uy/uz/rx/ry/rz |
| `id-invalid` / `ids-invalid` | 构件 id 非法/空数组/重复 | 用正整数、非空、去重 |
| `model-locked` | 锁定态写 | 先解锁再写，不要重试 |

## 6. 材料定义（`struct.add_material` / `struct.update_material` / `struct.delete_material`）

- 字段单位一律 SI：`E` / `fy` / `hardening` 是 **Pa**，`density` 是 kg/m³，`alphaT` 是 1/K，`nu` 无量纲；界面才按 MPa / mm 换算。
- `kind` 只接受 `concrete` / `steel` / `composite`；名称在文档内必须唯一（重名等于构件引用无法区分）。
- `E` 必填且为正；`nu` ∈ (0, 0.5)；`density` / `alphaT` / `fy` 给出时必须为正（`hardening ≥ 0`）。
- 更新是**补丁语义**：只给要改的字段，缺键保持原值；可选物理量用 `clear: ["nu","density",…]` 清空，不要传 0 假装清空。
- 删除仍被构件引用的材料会**拒绝**并给出引用数；先 `struct.update_member` 把那些构件的 `materialId` 改走，不要指望级联。
- 先用 `struct.list_definitions`（`kind:"material"`）拿真实 id，别猜。

## 7. 截面定义（`struct.add_section` / `struct.update_section` / `struct.delete_section`）

- 两类截面**不混用**：`category:"frame"` 必须给 `shape` + 形状参数；`category:"surface"` 的 `params` 只能有 `thickness`。
- 尺寸单位是**米**（`b:0.3` = 300 mm），参数键由 `shape` 决定：
  `rect` b/h、`circle` d、`ring` d/t、`h` h/b/tw/tf、`box` b/h/t、
  `tee` bf/tf/h/tw、`channel` h/b/tw/tf、`angle` a/b/t、`zed` h/b/tw/tf。
- 参数键与必填项以工具 schema 的说明为准（来自派生层同一份形状注册表）；未知键会显式拒绝，不要臆造 `t_w`。
- 更新时 `params` 是**完整参数表**（不是逐键合并）：换形状必须同时给全套参数，否则旧键会变成未知键。
- 删除仍被**同类构件**引用的截面会拒绝并给引用数（框架截面只看框架构件、面截面只看面构件）；先改 `sectionId`。
- 改截面尺寸会让引用构件的刚度与结果失效，改完重新 `struct.run`。

## 8. 与求解/验算的关系

- 任何影响求解的字段变化都会让旧结果过期；改完要重新 `struct.run` 再读结果。
- 截面/材料的物理参数变化同样进 `inputHash`；不要拿旧结果配新截面汇报。
- 改完跑 `struct.check` 时若结果过期会失败，先重算。

## 相关工具（真实名）

`struct.list_definitions`、`struct.add_material`、`struct.update_material`、`struct.delete_material`、`struct.add_section`、`struct.update_section`、`struct.delete_section`、`struct.get_document`、`struct.get_member`、`struct.add_member`、`struct.add_surface_member`、`struct.update_member`、`struct.update_members`、`struct.update_surface_member`、`struct.delete_members`、`struct.run`、`struct.check`、`struct.query_result`
