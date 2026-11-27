# 编组与施工阶段：显式集合、按组赋值与只激活构件

> 编组是显式集合（构件 id、连接 id、节点坐标引用）；施工阶段按组展开时只激活构件，含连接/节点引用的组会被拒绝。

## 1. 编组是什么

- `membership: 'explicit'` 是用户显式选择的集合；`resolved` 是特化插件按规则派生的集合，**不能当显式集合用**。
- 构件成员存对象侧 `groupIds`；连接成员同样存 `groupIds`；节点没有实体，成员关系只能存**组侧坐标引用**。
- 组 id 是正整数；删组时在同一条命令里清掉构件/连接上的该组，并丢弃组侧节点引用（一步撤销全恢复）。
- 节点坐标引用按 1e-6 m 量化、去重、按 (x,y,z) 字典序排序；坐标找不到落点只报 **warning** `group-node-ref-dangling`——几何改动不能让文档打不开。
- 变截面/细分/双向板导荷在派生期插值的中间结点不在文档几何里，不能被组引用。

## 2. 成员语义与计数

- 组的成员总数 = 构件 + 连接 + 节点引用；界面上要分类显示，不能只报一个数。
- 组内节点引用是**坐标**，不是节点 id；增删构件后派生节点 id 会指向别处，所以不存 id。
- 把组从 `explicit` 改成 `resolved` 时，若仍有构件/连接/节点引用会显式拒绝，并给出三类计数与清空路径。

## 3. 按组赋值（只作用于构件）

- 批量赋值的字段是构件补丁：`sectionId`、`materialId`、`releases`、`surface` 一类；不改变几何。
- 连接与节点**不是构件**，会被列进响应的 `skipped`（`target: 'link' | 'node'`，节点附坐标），原因写明“不是构件、没有可赋值属性”——静默跳过会让用户以为整组都改了。
- 当前 AI 工具面没有按组赋值工具；用工作台或 `POST /api/struct/groups/batch-assign`。

## 4. 施工阶段按组

- 阶段字段 `activateGroups` / `deactivateGroups` 写的是**显式编组 id**；与手写 `activates` / `deactivates` **取并集**，去重升序，文档里不展开成员。
- 展开发生在派生期：按当前文档的 `membership:'explicit'` 组展开成构件 id；组改了，下一次派生自然跟着变。
- 阶段只激活**构件**。引用含连接或节点引用的组 → 显式拒绝 `stage-group-non-member-references`，消息点名组名与三类计数，并给改法：拆出只含构件的组，或改用构件 id。
- 组不存在 → `stage-group-missing`；`resolved` 组 → `stage-group-not-explicit`；空组 → `stage-group-empty`。
- 阶段只支持 **2 结点杆系单元**（框架/桁架/索）；壳/实体组在派生前置拒绝 `stage-group-non-2node`，并给替代（改组分步 / 一次成型 / 等壳实体阶段化）。
- 同一阶段激活与拆除同一构件 → `stage-member-both`；跨阶段重复激活 → `stage-member-duplicate`；拆除未激活成员 → `stage-deactivate-inactive-member`。
- 阶段带 `deactivateGroups`（拆除）当前内核不支持（`case-stage-deactivation-not-implemented`）；不要用“近似不激活”替代。
- 首个阶段必须为空 → `stage-first-empty`；阶段自重不能凭空加到未激活构件（`stage-selfweight-no-members`）。

## 5. AI 工具面能做什么

- 读：`struct.get_document` 的 `counts.groups` 与 `cases` 清单（含类型）。
- 算：`struct.run_staged` 逐阶段求解，返回阶段数、阶段哈希、每阶段累计最大位移/反力/弯矩/轴力、新增激活构件数与警告。
- 解释拒绝：把 `stage-group-non-member-references` 等错误码翻译成“哪个组、含几构件/几连接/几节点、怎么改”。
- 当前**没有**建组/改组/按组赋值/编辑阶段的 AI 工具；这些走工作台或 HTTP。不要编造这类工具名。

## 6. 检查清单（阶段求解失败时）

1. 组是否存在、是否 `explicit`、是否为空。
2. 组里是否混入连接或节点引用（阶段只认构件）。
3. 组内是否有壳/实体构件（当前阶段化只支持 2 结点杆系）。
4. 是否有拆除动作或跨阶段重复激活。
5. 通过后仍失败：看 `struct.run_staged` 的错误与警告，不要改成 `struct.run` 冒充阶段结果。

## 相关工具（真实名）

`struct.get_document`、`struct.run_staged`、`struct.list_joints`、`struct.run`、`struct.check`
