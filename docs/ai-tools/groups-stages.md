# 编组与施工阶段：显式集合、按组赋值与只激活构件

> 编组是显式集合（构件 id、连接 id、节点 **joint id**）；施工阶段按组展开时只激活构件，含连接/节点成员的组会被拒绝。AI 能增改删编组、按组赋值与编辑阶段。

## 1. 编组是什么

- `membership: 'explicit'` 是用户显式选择的集合；`resolved` 是特化插件按规则派生的集合，**不能当显式集合用**。
- 构件成员存对象侧 `groupIds`；连接（`members[kind:'link']`）成员同样存 `groupIds`；节点成员存**组侧 `jointIds`**（joint id 数组，v7 的节点是持久实体）。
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

## 4. 按组赋值（只作用于构件）

- `struct.batch_assign_group` 把同一个属性值一次应用到显式编组的全部**适用**构件；字段只有 `sectionId` / `materialId` / `releases` / `surface`，目标值用与字段同名的参数给。
- 截面按构件种类与截面用途匹配，端部释放只作用框架，面行为只作用面，材料对框架 / 面 / 体块都适用。
- 连接与节点**不是构件**，会被列进响应的 `skipped`（`target: 'link' | 'node'`，节点附坐标），原因写明“不是构件、没有可赋值属性”——静默跳过会让用户以为整组都改了。
- **空组**、`resolved` 组、全部成员都不适用时拒绝且不写；一条命令 = 一步撤销。

## 5. 施工阶段按组

- 阶段字段 `activateGroups` / `deactivateGroups` 写的是**显式编组 id**；与手写 `activates` / `deactivates` **取并集**，去重升序，文档里不展开成员。
- 展开发生在派生期：按当前文档的 `membership:'explicit'` 组展开成构件 id；组改了，下一次派生自然跟着变。
- 阶段只激活**构件**。引用含连接或节点成员的组 → 显式拒绝 `stage-group-non-member-references`，消息点名组名与三类计数，并给改法：拆出只含构件的组，或改用构件 id。
- 组不存在 → `stage-group-missing`；`resolved` 组 → `stage-group-not-explicit`；空组 → `stage-group-empty`。
- 阶段只支持 **2 结点杆系单元**（框架/桁架/索）；壳/实体组在派生前置拒绝 `stage-group-non-2node`，并给替代（改组分步 / 一次成型 / 等壳实体阶段化）。
- 同一阶段激活与拆除同一构件 → `stage-member-both`；跨阶段重复激活 → `stage-member-duplicate`；拆除未激活成员 → `stage-deactivate-inactive-member`。
- 阶段带 `deactivateGroups`（拆除）当前内核不支持（`case-stage-deactivation-not-implemented`）；不要用“近似不激活”替代。
- 首个阶段必须为空 → `stage-first-empty`；阶段自重不能凭空加到未激活构件（`stage-selfweight-no-members`）。

## 6. 编辑施工阶段（AI 工具）

- 阶段属于一条 `staged-construction` **工况**的 `spec.stages`，没有实体 id；按**阶段名**寻址（名字是阶段结果的键，同一工况内唯一）。
- `struct.add_stage`：在阶段序列末尾追加一个阶段，`stage` 可给 `name` / `activates` / `deactivates` / `activateGroups` / `deactivateGroups` / `loads`。文档还没有施工阶段工况时**顺带创建**一条（`caseName` 可命名，缺省“施工阶段”）。
- `struct.update_stage`：按 `stageName` 打补丁，省略的键保持原值；数组与 `loads` 一旦给出就是完整替换（空数组 = 清空）。改名不能与同工况其它阶段重名。
- `struct.delete_stage`：按 `stageName` 删除；**拒绝删最后一个阶段**（空阶段序列会让派生显式失败 `staged-empty`）——要取消阶段化请删除整条施工阶段工况。
- 写前对**候选文档**跑完整文档校验，只有本次编辑新增的 error 才拒绝；未知组 / resolved 组 / 空组 / 含连接或节点引用的组、构件不存在、跨阶段重复激活、阶段重名、首阶段为空都在这里拦住。失败零写入、不记历史。
- 一条施工阶段工况的阶段序列是唯一缓存槽；文档出现多条 `staged-construction` 时显式拒绝，用 `caseName` 指定改哪一条。

## 7. AI 工具面能做什么

- 读：`struct.list_groups`（编组 + 阶段计划）、`struct.get_document` 的 `counts.groups` 与 `cases` 清单。
- 编组写：`struct.add_group` / `struct.update_group` / `struct.delete_group` / `struct.assign_group`（构件 / 连接 / 节点引用） / `struct.batch_assign_group`（按组赋值）。
- 阶段写：`struct.add_stage` / `struct.update_stage` / `struct.delete_stage`。
- 算：用户触发**阶段化求解**后，返回阶段数、阶段哈希、每阶段累计最大位移/反力/弯矩/轴力、新增激活构件数与警告。
- 解释拒绝：把 `stage-group-non-member-references` 等错误码翻译成“哪个组、含几构件/几连接/几节点、怎么改”。

## 8. 检查清单（阶段求解失败时）

1. 组是否存在、是否 `explicit`、是否为空。
2. 组里是否混入连接或节点引用（阶段只认构件）。
3. 组内是否有壳/实体构件（当前阶段化只支持 2 结点杆系）。
4. 是否有拆除动作或跨阶段重复激活。
5. 通过后仍失败：看阶段化求解的错误与警告，不要把一次性求解结果冒充阶段结果（两者都由用户触发）。

## 相关工具（真实名）

`struct.list_groups`、`struct.add_group`、`struct.update_group`、`struct.delete_group`、`struct.assign_group`、`struct.batch_assign_group`、`struct.add_stage`、`struct.update_stage`、`struct.delete_stage`、`struct.get_document`、`struct.list_joints`、`struct.check`
