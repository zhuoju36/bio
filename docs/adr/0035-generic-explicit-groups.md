# ADR-0035 通用显式编组——成员单一真相源与两条成员语义

- 状态：**accepted（2026-11-27，P7.1 任务书；用户裁决：通用编组 = 用户显式定义的构件集合，SAP2000 Groups 语义）**
- 关联：ADR-0033（通用编组与特化组织轴分离）、ADR-0017 §三（分组与特化）、ADR-0022（施工阶段）
- 影响包：`bio-struct-analysis`（`Group` / `DocumentMember` / 校验）、`bio-struct-model`（存储命令与撤销）、
  `examples/bio-demo-web`（`POST /api/struct/groups`）、`bio-plugin-struct-workbench`（树 / 属性 / 命令 / i18n）
- 后续：P7.2 分步施工按组激活 / 拆除

## 背景

ADR-0033 把"楼层"从通用层清走，并留下一条未落地的决策：通用编组是**另一套语义**——
用户显式选择的构件集合，用于管理与选择、批量操作、显示控制，以及后续分步施工。
它不能用 `GroupKindSpec.resolve()` 的几何派生表达（用户选集合，不是按规则算集合）。

本 ADR 固定这套语义的文档字段、单一真相源、校验边界与命令粒度。

## 决策

### D1 两条成员语义，写在同一字段上区分

`Group.membership?: 'explicit' | 'resolved'`：

| 值 | 成员归属 | `kind` 语义 | 典型用途 |
|---|---|---|---|
| `resolved`（**缺省**） | 不存；查询时由特化 `GroupKindSpec.resolve()` 算 | 必须注册了该种类的特化 | 楼层 / 跨 / 节间等特化组织轴 |
| `explicit` | 存 `DocumentMember.groupIds` | **自由标签**，不要求任何特化注册 | 用户编组（管理/选择/批量/显示/分步施工） |

`membership` 缺失 = `resolved`：旧文档逐位不变，不需要迁移；旧插件读到 `membership`
只当未知字段保留。两种语义**不混用**：一个组只能是其中一种，构件不能挂到
`resolved` 组上（校验 `member-group-not-explicit`），`explicit` 组的成员也不能被
`resolve()` 二次派生。

### D2 成员关系只存构件一侧（单一真相源）

```jsonc
{
  "groups": [
    { "id": 12, "kind": "group", "name": "屋面管理组", "membership": "explicit", "attributes": {} }
  ],
  "members": [
    { "id": 1, "groupIds": [12] },
    { "id": 2, "groupIds": [12, 15] }
  ]
}
```

- **不允许**同时存 `Group.memberIds`。两份镜像必须在"删构件 / 删组 / 撤销 / 文档合并 /
  另一个客户端编辑"每一条路径上同步，任何一处漏改都会让"组里有几根"与"构件属于哪个组"
  永久分叉；而这类分叉不会报错，只会让后续"按组批量改"悄悄漏掉构件。
- 成员写入路径归一：**正整数、去重、升序**；空集合**省略字段**（不写 `groupIds: []`），
  否则同一成员集合有两种逐位不同的 JSON，撤销记账 / diff / 序列化比较会误判。
- 删构件：成员关系随构件消失，组计数自然下降，不需要清理逻辑。
- 删组：`StructModelStore.removeGroup` 在**同一条命令**里把全部成员 `groupIds` 中的该组去掉；
  校验器再兜底报 `member-group-missing`（手改文档 / 跨版本合并仍可能留下悬空引用）。
- 引用完整性：`groupIds` 引用的组必须存在，且必须是 `explicit`。

### D3 `explicit` 组的 `kind` 是自由标签、不要求注册

`explicit` 组跳过 `group-kind-unknown` 与 `attributes` 的种类 schema 校验：
- 若仍要求"先注册一个只有标签意义的特化"，通用编组就会被重新绑回特化轴（ADR-0033 D1）；
- `attributes` 对通用编组没有字段语义，只存与显示（面板只读 `attributes.note`，不特判其它键）。

`resolved` 组保持原有校验（未注册种类 warning、attributes 按 spec 校验），
未装配特化仍可只读打开（ADR-0017 §五 降级语义）。

### D4 命令粒度：一个用户动作 = 一步撤销

`bio-struct-model` 新增/扩展（全部 `#runCommand`，可撤销）：

| 命令 | 语义 | 撤销粒度 |
|---|---|---|
| `addGroup({ membership })` | 建组；非法 `membership` 显式失败 | 1 步 |
| `assignMembersToGroup(groupId, memberIds)` | 批加入；组必须 explicit、构件必须存在、去重升序 | 1 步（N 个构件） |
| `removeMembersFromGroup(groupId, memberIds)` | 批移除；不在组里的构件无操作、不占撤销步 | 1 步 |
| `setGroupMembers(groupId, memberIds)` | 整体设置成员集（加入 + 移出同一条命令） | 1 步 |
| `removeGroup(id)` | 删组 + 清全部成员引用（构件保留） | 1 步 |
| `updateGroup` | 拒绝 `explicit → resolved` 时仍有成员（否则成员悬空） | 1 步 |

`updateMember(..., 'patch')` 不触碰未提交的 `groupIds`（补丁语义本来如此，本轮补测试钉住）。

### D5 服务端：`POST /api/struct/groups` + 锁定 422

```jsonc
{ "action": "create", "group": { "name": "屋面管理组" }, "memberIds": [1, 2, 3] }
{ "action": "update", "id": 12, "group": { "name": "新名" } }   // 部分补丁
{ "action": "remove", "id": 12 }
{ "action": "assign" | "unassign", "id": 12, "memberIds": [1] }
```

- `create + memberIds` 在**一个事务**里完成（建组 + 加成员 = 一步撤销）；
- 成功响应带**最新文档**与 `memberCount`：客户端不猜规范化后的 `groupIds`；
- 失败 400 + 可读 `issues`；**锁定态 422 + 解锁指引**（与其它编辑端点的 409 区分：
  编组是纯管理操作，请求本身合法，只是会话不可写）；
- 只创建 / 操作 `explicit` 组；显式传 `resolved` 被拒并指向本 ADR；
- `membership` 不允许在 `update` 里切换（语义切换不是字段改写）；
- 历史记账：`新建编组「X」/ 修改编组 / 加入编组「X」/ 从编组…移除构件 / 删除编组`。

结构工具（AI / `bio-plugin-struct-tools`）**暂不**加编组 CRUD：见"遗留"。

### D6 UI：模型树「编组」组 + 编组过滤 + 属性面板

- 模型树新增「编组」组，**只列 `membership:'explicit'`**，按 `order` → `name` → `id` 排序，
  行显示名称 + 成员数（成员数从构件侧数，与单一真相源一致）；底部"另有 N 个分组"只数
  `resolved` 特化分组，避免同一个组被数两遍。
- 点编组行 = 选中该组（`selection.kind='group'`）+ 选中全部成员（画布高亮 + H 可隐藏）
  + 构件表过滤到成员（新增 `groupFilter`，与 `definitionFilter` 同构、互斥设置，可清除）。
- 属性面板显示 名称 / 类型（通用编组-显式成员）/ 成员数 / 成员类型分布（框架/面/体块计数）
  / 备注（`attributes.note`，可选）；**不出现**标高 / 层高这类特化字段（ADR-0033 D1）。
- 功能区「建模」页「编组」组 5 条命令：新建（从当前选中构件，默认名「编组 N」）、
  重命名、删除（说明成员保留、仅解除关联、需确认）、加入编组、从编组移除。
  锁定态禁用并说明解锁路径；`run` 再过 `guardModelEdit` 兜底，锁定态零写请求。
- 对话框失败**不关窗**、就地显示服务端原因；样式走原语与 token，`check:styles` 新增 0。

### D7 与 P7.2 / 特化分组的边界

- P7.2 的分步施工按组激活 / 拆除**只依赖显式成员**（本 ADR 的 `groupIds`），
  不读 `resolve()`；阶段（ADR-0022）仍表达"第 k 步激活什么"，组表达"哪些构件一起动"。
- 与特化分组（楼层 / 跨）不混用：后者仍是 `resolved` + `resolve()`，成员不落文档。
- DXF 图层建组、Link / 支座入组、组颜色 / 图层、按组批量改截面 / 材料属于后续；
  本轮只提供"选择组内构件"的基础能力，批量赋值复用现有构件编辑命令。

## 被否方案

1. **`Group.memberIds` 与 `member.groupIds` 二选一（或双写）**：双写必然分叉；只存组侧则
   删构件留下悬空 id、删组要遍历全部构件，且"这根构件属于哪些组"变成 O(组数)。
   选构件侧：删构件天然清理，查询"某根构件的组"是 O(1) 字段读取。
2. **用 `resolve()` 表达显式集合**：几何规则无法表达"用户挑的这三根"；分步施工需要稳定、
   可跨几何修改保持的成员身份。
3. **`membership` 必填**：旧文档（无该字段）会被判非法，必须迁移；缺省 = resolved
   让旧文档零迁移、逐位不变。
4. **`explicit` 组也要求注册 `kind`**：把通用层重新绑回特化轴，直接违反 ADR-0033 D1。
5. **在 `update` 里切换 membership**：静默把显式成员留成悬空引用（或把特化分组塞进
   用户成员），用户看不到语义切换。要求新建目标语义的组并迁移成员。
6. **把编组 CRUD 加进 AI 工具表**：工具契约（ADR-0016）需要确认闸门与影响面说明；
   等 UI 闭环稳定后再加，避免"模型能一键改组而界面还没有可读的选择上下文"。

## 后果

- 契约新增 `GROUP_MEMBERSHIPS` / `GroupMembership` / `isGroupMembership` /
  `groupMembershipOf`；`DocumentMember.groupIds`。
- 校验新增错误码：`group-membership-invalid`、`member-group-ids-invalid`、
  `member-group-ids-duplicate`、`member-group-ids-unsorted`、`member-group-missing`、
  `member-group-not-explicit`；`explicit` 组不报 `group-kind-unknown` /
  `group-attributes-invalid`。
- 旧文档（无 `membership` / `groupIds`）序列化与校验行为逐位不变；无迁移。
- `StructModelStore` 新增 4 条编组命令；`removeGroup` 语义扩展为"删组 + 清成员引用"。
- 真机验收 `docs/ui-mockups/real/p115-acceptance.mjs`（68 项）覆盖建组 → 加 3 根 →
  树计数 → 点击过滤 → 属性面板 → 重命名 → 移除 1 根 → 删组 → 撤销 → 锁定 422 →
  刷新持久化 → H 隐藏组内构件。

## 遗留

- P7.2：`stage.activateGroups / deactivateGroups`（分步施工按组）；本轮不实现。
- AI / 工具表编组 CRUD（待确认闸门与"当前选择"上下文）。
- 组颜色 / 图层、Link / 支座入组、DXF 图层建组、按组批量改截面 / 材料。

---

## 附录（P7.4 修订）：成员扩展到连接与节点

本 ADR 的 D1/D2 写的是"显式编组 = **构件**集合"。P7.4 在不改变下列原则的前提下
扩展了成员的**种类**（详见 [ADR-0042](0042-group-members-links-and-nodes.md)）：

- **单一真相源仍在对象侧**：连接与构件同构，成员存 `DocumentLink.groupIds`
  （正整数、去重、升序、空集合省略），删连接天然清理、删组同一条命令清引用；
- **一个显式例外**：节点在文档层没有实体（派生结点 id 只是视图顺序号），
  只能按坐标引用 → `Group.nodeRefs`。写入时按 `nodeKey` 容差量化到网格、
  去重、按 (x,y,z) 字典序排序；悬空（几何里找不到该坐标）只报 warning
  `group-node-ref-dangling`，不挡文档打开；
- **两种成员语义仍然不混用**：`nodeRefs` 只允许出现在 `membership: 'explicit'` 组上；
- **阶段 / 批量边界**：施工阶段按组只展开构件，引用含连接 / 节点引用的组时显式拒绝
  （`stage-group-non-member-references`）；按组批量赋值把连接 / 节点逐项计入 `skipped`。

因此"成员单一真相源在对象侧"这句话应读作：**能从对象侧挂的成员一律挂对象侧；
文档层没有实体的节点按坐标引用，是本 ADR 的唯一显式例外**。
