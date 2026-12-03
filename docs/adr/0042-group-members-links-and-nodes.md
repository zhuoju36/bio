# ADR-0042 编组成员扩展到连接 Link 与节点 Node——坐标引用的显式例外

- 状态：**accepted（2026-11-27，P7.4 任务书；用户裁决：编组可含连接与派生结点，节点按坐标引用）**
- 关联：ADR-0035（通用显式编组，成员单一真相源）、ADR-0036（分步施工按组）、ADR-0033（通用编组与特化轴分离）、ADR-0017 §一（文档层没有结点实体）
- 影响包：`bio-struct-analysis`（`DocumentLink` / `Group` / 校验 / 规范化）、`bio-struct-model`（存储命令 / 派生阶段展开）、`examples/bio-demo-web`（`POST /api/struct/groups` / 按组批量赋值）、`bio-plugin-struct-workbench`（树 / 属性 / 命令 / i18n）、`bio-plugin-struct`（视口连接绘制 / 组高亮 / 按组着色）
- 后续：结点实体化（另立 ADR）——**已由 [ADR-0056](0056-struct-document-v7-joints-first.md) 完成**
  （v7 起 `Group.nodeRefs` 删除，改为 `Group.jointIds`）；本 ADR 保留为当时的决策记录。

## 背景

P7.1 的通用编组只承认**构件**成员：`DocumentMember.groupIds` 是唯一真相源（ADR-0035 D2）。
但用户在模型里管理的是"这一片结构"，其中既包括梁柱板，也包括：

- **连接（Link）**：半刚性节点 / 隔震垫 / 垫块。它是独立实体（`DocumentLink`，不是构件），
  有 id、没有截面，删除、选择、显示都已经是独立路径；
- **节点（Node）**：文档层**没有结点实体**（ADR-0017 §一）。结点是构件控制点 / 板墙角点 /
  体块顶点 / Link 端点按 `nodeKey`（1e-6 m）合并出来的**派生产物**，其 id 只是本次视图里的
  顺序号；`ProjectDocument.isolatedNodes` 也只是绘图锚点，没有 id。

于是"编组能选什么"与"用户以为什么能选"出现缺口：树里能点连接、能点节点，但加不进组；
组面板也只显示构件数。本 ADR 固定扩展这两类成员的存储、规范化、悬空口径与阶段/批量边界。

## 决策

### D1 连接与构件同构：`DocumentLink.groupIds`

```jsonc
{
  "groups": [{ "id": 12, "name": "隔震层", "membership": "explicit", "attributes": {} }],
  "links": [{ "id": 70, "positions": [[0,0,0],[0,0,3]], "stiffness": [/* 6 */], "groupIds": [12] }]
}
```

- 成员关系仍然只存**对象一侧**：删连接时引用随对象消失，不需要"从组里清 id"的级联；
  删组时由 `StructModelStore.removeGroup` 在**同一条命令**里清掉连接上的该组。
- 写入规范化与构件完全一致：正整数、去重、**升序**、空集合省略字段。
- 校验码与构件同构但独立命名：`link-group-ids-invalid` / `-duplicate` / `-unsorted` /
  `link-group-missing` / `link-group-not-explicit`。合并成一套会让"报的是构件还是连接"
  只能靠字符串猜。

**否掉的方案**：`Group.linkIds` 镜像。它会把"删连接 / 删组 / 撤销 / 跨客户端编辑"四条路径
都变成两份真值的同步问题，与 ADR-0035 D2 的理由完全相同。

### D2 节点按坐标引用：`Group.nodeRefs`

```jsonc
{
  "groups": [{
    "id": 12, "name": "隔震层", "membership": "explicit",
    "nodeRefs": [[0,0,0],[0,0,3]]
  }]
}
```

这是对"成员单一真相源在对象侧"的**显式例外**，不是遗忘：

- 文档层没有结点实体可挂 id；派生结点 id 在增删构件后会指向另一个结点，写进文档就是
  "看起来保存了、打开后指向别处"的静默错位；
- 唯一稳定的身份是**坐标**。坐标只能存在组这一侧（节点没有对象可挂），因此成员关系在这里
  第一次出现"组侧字段"。

**写入规范化**（`normalizeNodeRefs`，store 与服务端共用）：

1. 每项必须是 3 个有限数（坐标可以为 0，负坐标合法）；
2. 按 `nodeKey` 的同一容差**逐轴量化到网格**：`round(v / 1e-6) * 1e-6`（-0 归一成 0）。
   量化保证同一物理点的不同浮点写法得到逐位相同的文档，也保证"派生合并"与"引用比较"
   使用同一套容差；
3. 按量化后的 `nodeKey` **去重**（集合语义）；
4. 按 **(x, y, z) 字典序**排序（不是 `nodeKey` 字符串序：字符串序把 `-1` 排在 `0` 后面，
   diff / 界面看不出几何顺序）；空集合省略字段。

校验（`group-node-refs-*`）：

| 问题 | 级别 |
|---|---|
| 不是坐标数组 / 某项不是 3 个有限数 | error |
| 两项按 `nodeKey` 落在同一位置（重复引用） | error |
| 未按 (x,y,z) 字典序排列 | error |
| 组是 `resolved`（成员由特化规则派生）却带 nodeRefs | error |
| 坐标在括号内锚点集合里找不到 | **warning** |

### D3 悬空引用只报 warning

悬空判据：坐标在**文档几何锚点**（构件控制点 / 板墙角点 / 体块顶点 / 连接与刚性连接端点）
与 `isolatedNodes` 里都找不到 → `group-node-ref-dangling`（**warning**）。

为什么不是 error：

- 几何改动（挪一根柱、删一块板）本来就可能让旧的节点引用失去落点；如果报 error，
  用户会卡在"文档打不开 → 改不了几何 / 改不了组"的死锁里，而用户正需要进来删掉引用；
- 悬空引用不影响派生、求解、导出：它只是组里一条"暂时指不到东西"的成员记录；
- 组面板显示"节点 N（其中 M 悬空）"，视口不为悬空坐标画标记——问题**可见且可操作**，
  不需要靠拒绝打开来强调。

**已知口径边界**：变截面 / 构件细分 / 双向板导荷切分在派生期插值出来的中间结点不在文档几何里，
因此不能被 `nodeRefs` 引用（会报悬空）。界面能选中的节点行也只来自同一份文档锚点，
用户没有入口写出这种引用；手改文档写出时报悬空并给出改法，比静默接受安全。

### D4 删除级联

| 操作 | 结果 |
|---|---|
| 删连接 | 连接对象消失，组计数自然下降；`Group.nodeRefs` 不受影响 |
| 删构件 | 同上（成员关系随对象消失） |
| 删组 | **同一条命令**：清所有构件与连接的该组 `groupIds`、丢弃组侧 `nodeRefs`；一步撤销全部恢复 |
| `explicit → resolved` | 仍有构件 / 连接 / 节点引用时**显式拒绝**，消息给出三类计数与清空命令 |

节点引用没有"对象删除"这条路径：组被删除时它随组一起消失。

### D5 施工阶段与按组赋值的边界

- **施工阶段只激活构件**。`activateGroups` / `deactivateGroups` 引用含连接或 `nodeRefs` 的组时，
  校验与派生都**显式拒绝**：`stage-group-non-member-references`，消息点名组名与
  构件 / 连接 / 节点三类计数，并给出改法（拆出只含构件的组，或改用 `activates` / `deactivates`
  写构件 id）。静默忽略会让"这一阶段装了这个组"与用户看到的成员数脱节。
- **按组批量赋值只作用于构件**。连接逐条、节点逐项写进响应的 `skipped`
  （`target: 'link' | 'node'`，节点附坐标），原因写明"不是构件、没有可赋值属性"；
  静默跳过会让用户以为整组都改了。
- 连接 / 支座参与施工阶段启停、按组荷载赋值：本轮不做（见"明确不做"）。

### D6 UI 与颜色

- 模型树"编组"行的成员总数 = **构件 + 连接 + 节点**，明细分类；
- 属性面板分类计数（框架 / 面 / 体块 / 连接 / 节点），节点行给"其中 M 悬空"；
- 命令：连接行与派生节点行都可「加入编组」；节点 id 在命令里**当场换成坐标**
  （与模型树同一份 `deriveNodes`）；`disabledReason` 区分"没有可加入的选中对象"；
- 组选中时，构件走既有选择高亮，连接与按坐标引用的节点走
  `bio:struct-group-highlight`（只高亮、不改变选择）：视口选择一次只能有一条连接 / 一个结点，
  把组内全部连接塞进"当前选中"会让属性面板跳到组里第一条连接；
- **组颜色 / 按组着色只作用于构件与连接**：连接在视口里是可选择、可绘制的真实图元，
  必须能看出"这个组覆盖了哪几条连接"；节点是派生产物，结点颜色属于选择 / 支座 / 结果图层，
  给它上组色会与"选中 = 青色"冲突，节点成员只用高亮点标记表达。
- 视口新增连接线绘制（默认灰蓝，按组着色用组色，选中 / 组高亮用强调色，颜色写在连接批次的
  顶点色里）。为什么不做连接拾取：连接没有截面与端点手柄，选择入口仍走模型树（既有约定）。

### D7 否掉的方案

1. **结点实体化（`nodes` + 构件 `nodeIds` 引用）**：架构级正解，能把支座 / 荷载 / 编组节点
   成员都变成 id 引用；代价是文档 schema 升版 + 派生层重写 + 迁移。本轮不做，另立 ADR。
2. **`Group.nodeIds` 引用派生结点 id**：派生 id 是视图顺序号，增删构件后指向别处，
   不能进文档。
3. **`Group.linkIds` 镜像**：见 D1。
4. **悬空引用报 error**：会让几何改动把文档锁死，见 D3。
5. **施工阶段静默忽略连接 / 节点**：会让阶段成员语义与界面计数分叉，违反"不静默降级"。
6. **节点参与按组着色**：与选择色冲突，见 D6。

## 后果

- 契约：`DocumentLink.groupIds?: readonly number[]`、`Group.nodeRefs?: readonly Point3[]`、
  `quantizeNodePoint` / `normalizeNodeRefs`。
- 校验新增：`link-group-ids-invalid` / `link-group-ids-duplicate` / `link-group-ids-unsorted` /
  `link-group-missing` / `link-group-not-explicit` / `group-node-refs-invalid` /
  `group-node-refs-duplicate` / `group-node-refs-unsorted` / `group-node-refs-not-explicit` /
  `group-node-ref-dangling`（warning）/ `stage-group-non-member-references`。
- 存储：`assignMembersToGroup` / `removeMembersFromGroup` 增加第三参
  `{ linkIds, nodeRefs }`；删除组级联扩展到连接与组侧引用；
  `updateGroup` 的 explicit → resolved 守卫覆盖三类成员。
- 派生：`expandStagedGroupReferences` 接收连接集合，含非构件成员的组显式失败。
- 服务端：`POST /api/struct/groups` 的 create / assign / unassign 接受 `linkIds` / `nodeRefs`，
  成功响应给 `counts { members, links, nodes }`；按组赋值 `skipped` 增加连接 / 节点条目。
- 旧文档（无 `groupIds` / `nodeRefs`）序列化与校验行为逐位不变；无迁移。
- 真机验收 `docs/ui-mockups/real/p123-acceptance.mjs`（54 项）覆盖建组 → 加连接 → 加 2 节点 →
  刷新持久化 → 阶段按组拒绝 → 按组赋值跳过 → 删连接计数下降 → 移动几何悬空 warning。

## 遗留

- 结点实体化（另立 ADR）；届时 `Group.nodeRefs` 应迁移为 `nodeIds`。
- 连接 / 支座参与施工阶段启停、按组荷载赋值。
- 组嵌套 UI、AI 编组工具。
