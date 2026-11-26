# ADR-0036 按组分步施工——阶段写显式编组，展开在派生期

- 状态：**accepted（2026-11-27，P7.2 任务书；用户裁决：施工阶段按组控制 = SAP2000 Staged Construction by Group 语义）**
- 关联：ADR-0035（通用显式编组）、ADR-0033（通用编组与特化组织轴分离）、ADR-0022（施工阶段）、ADR-0024（工况即分析）
- 影响包：`bio-struct-analysis`（`StagedConstructionStage` / 文档校验 / 分析级拒绝）、
  `bio-struct-model`（派生期展开）、`bio-plugin-struct-workbench`（阶段视图 / 工况对话框 / i18n）
- 后续：P5.2 的壳 / 实体阶段化；结构化阶段编辑器（本轮仍为 JSON 文本）

## 背景

P7.1 落地了**通用显式编组**（ADR-0035）：用户显式选择构件集合，成员只存在
`DocumentMember.groupIds`（单一真相源），`Group.membership: 'explicit'`。它存在的
一个明确目的就是"后续分步施工按组激活 / 拆除"。

施工阶段（ADR-0022 / ADR-0024）此前只能手写 `activates: memberId[]`。这对
"按施工段 / 按层 / 按区域"建模很不方便：用户刚在界面上按组选好构件，仍要把
组内所有 id 抄进阶段 JSON；组一改，阶段就静默漏构件。SAP2000 的 Staged
Construction 允许直接按 Group 添加 / 移除对象，正是为了避免这份镜像。

本 ADR 固定"阶段按组"的文档字段、展开时机、校验与失败策略。

## 决策

### D1 阶段只写**显式编组 id**，不写展开后的成员

```jsonc
{
  "loadCases": [
    {
      "name": "三段施工",
      "type": "staged-construction",
      "spec": {
        "type": "staged-construction",
        "stages": [
          { "name": "第 1 段", "activateGroups": [12], "loads": [{ "pattern": "恒载", "factor": 1 }] },
          { "name": "第 2 段", "deactivateGroups": [12], "activateGroups": [13] }
        ]
      }
    }
  ]
}
```

- `activateGroups` / `deactivateGroups`：`readonly number[]`，元素是**通用显式编组**
  的 id（`Group.membership === 'explicit'`）。
- 与同阶段的 `activates` / `deactivates` **取并集**：一个阶段可以一部分手写 id、
  一部分按组；组展开的成员与手写 id 重叠不算重复激活（同一个集合的两种表达）。
- 并集结果**去重、升序归一**；文档里**不存**展开后的成员列表。

### D2 展开在派生期完成

派生入口（`bio-struct-model/src/derive.ts` 的 `expandStagedGroupReferences`）按
**当前文档**的 `member.groupIds` 把组展开成构件 id，然后把规范化后的阶段写回
IR 的 `staged-construction` 工况 `spec`：

- 文档层仍是"一个模型 + 一份计划"（ADR-0022 §一）；组是计划里的引用，不是第二份模型；
- 成员关系的单一真相源仍是构件一侧（ADR-0035 D2）。若文档里另存展开结果，删构件 /
  改组 / 撤销 / 另一个客户端编辑都要同步两份镜像，任何一处漏改都会让"阶段装了什么"
  与"组里现在有谁"永久分叉且不报错；
- 派生是纯函数，每次从当前文档重算：组改了，下一次派生的阶段自然跟着变，不需要
  迁移或失效逻辑；
- IR 里只有展开后的真实构件 id，求解器 / 报告 / 外部工具看到的就是最终集合
  （**不改内核输入形状**、不给 `AnalysisModel` 加阶段表）。

`DerivedStage` 额外保留 `activatedByGroups` / 阶段计划里的 `deactivatedByGroups`
供界面与报告显示"这一步来自哪个组"；它们**不进阶段哈希**：改这些组本身会改变
展开后的成员，阶段子模型哈希自然会变，组 id 只是来源标签。

### D3 字段进 `inputHash`

`activateGroups` / `deactivateGroups` 是**会影响求解结果**的输入：改组、删组、
改成员都会改变阶段的活动集。文档规范化序列化（递归键排序 + 数字 `toPrecision(12)`）
自动覆盖这两个字段；派生再把展开结果写进 IR，`hashAnalysisModel` 与
`hashStagedAnalysis` 都跟着变。**不维护手写字段清单**。

派生把按组 / 手写两种写法规范化成同一份阶段 IR，因此：

```text
doc(activateGroups: [12], 组 12 = [1,2,4])  ≡  doc(activates: [1,2,4])
```

完整 IR、阶段子 IR、`hashAnalysisModel`、`hashStagedAnalysis` 与真机求解结果
**逐位一致**（单测与 femrs 真机对拍都钉住）。

### D4 只接受 `explicit` 组，不接受 `resolved` 组

`resolved` 组的成员由特化 `GroupKindSpec.resolve()` 按几何 / 属性规则派生
（ADR-0017 §三、ADR-0033 D2）。同一份文档在不同插件版本、几何改动后可能得到不同
集合；把它当施工阶段的显式集合，会让"这一阶段到底装了什么"随派生规则漂移。
因此：

- 引用不存在的组 → `stage-group-missing`；
- 引用 `resolved` 组（含 `membership` 缺省）→ `stage-group-not-explicit`，
  消息点名组、`membership` 与 ADR-0035：**特化分组的归属是派生规则，不能当显式集合**；
- 空组（无成员）→ `stage-group-empty`，提示先给该组加构件。

### D5 失败策略：显式失败，不静默降级

汇总（文档校验 + 派生兜底**同口径**）：

| 情形 | 错误码 | 说明 |
|---|---|---|
| 组不存在 | `stage-group-missing` | 点名组 id / 字段 / 阶段 |
| `resolved` 组 | `stage-group-not-explicit` | 点名组名 / membership / ADR-0035 |
| 空组 | `stage-group-empty` | 点名组与"先给该组加构件" |
| 同阶段激活 ∩ 拆除 ≠ ∅ | `stage-member-both` | 阶段是集合、没有语句先后；必须拆成两阶段 |
| 跨阶段重复激活 | `stage-member-duplicate` | 沿用现有规则，消息点明"来自编组 X" |
| 拆除未激活成员 | `stage-deactivate-inactive-member` | 沿用现有规则，消息点名编组 |
| 展开后含壳 / 实体等非 2 结点单元 | `stage-group-non-2node` | **派生前置 fail-closed**：点名组、组内构件、"施工阶段只支持 2 结点单元（框架 / 桁架 / 索）"，给替代方案：改组分步 / 一次成型 / 等 P5.2 |
| 阶段带 `deactivateGroups`（分析期） | `case-stage-deactivation-not-implemented` | 内核 staged 入口只支持活动集单调增长；与手写 `deactivates` 同口径 |

壳 / 实体组为什么在**派生之前**就拒绝：当前内核的阶段建模器只提供 2 结点杆系单元
（`staged_supported = false`），壳 / 实体的无应力安装构形（含法向翘曲）没有定义。
等求解时才由内核抛一条 `NOT_IMPLEMENTED` 会丢失"哪个组、哪根构件、怎么改"的信息；
在派生入口点名拒绝，用户才能改。壳 / 实体阶段化属于 P5.2。

### D6 与 SAP2000 的对应

| SAP2000 | 本项目 | 差异 |
|---|---|---|
| Define → Groups | `Group.membership: 'explicit'` + `DocumentMember.groupIds` | 成员单一真相源在构件侧（SAP 的组记录成员，本项目的文档不可变快照更适合构件侧） |
| Staged Construction → Add / Remove Objects to Group | `activateGroups` / `deactivateGroups` | 语义相同：按组把对象加入 / 移出当前阶段的活动集 |
| Add / Remove by Selection | `activates` / `deactivates` | 两种写法可混用，同阶段取并集 |
| 阶段操作按顺序执行 | **增量集合**，同一阶段内激活 / 拆除没有先后 | 我们的阶段是"该阶段末的集合增量"；同一对象不能在同一阶段既装又拆（显式失败），要"先拆后装"请拆成两个阶段 |
| Group 可含壳 / 实体 | 本轮只允许 2 结点单元 | 内核还没有壳 / 实体阶段化（P5.2）；组里含壳 / 实体时 fail-closed，不偷偷忽略 |
| 阶段定义里存展开后的对象 | 只存组 id，派生期展开 | 避免第二份成员镜像；组改动自动跟随 |

### D7 明确不做

- 结构化阶段编辑器：本轮界面仍是 JSON 文本域（只补帮助文案、可用编组清单与前置校验）；
- Link / 支座入组：既有阶段规则仍要求支座从第 1 阶段起生效；
- 壳 / 实体阶段（P5.2）；
- AI 编组 / 阶段生成工具。

## 被否方案

1. **阶段里存展开后的成员列表**：会在文档里制造第二份成员镜像；改组 / 删构件 /
   撤销都要同步，任何漏改都是静默漏构件（ADR-0035 D2 的同一条理由）。
2. **允许引用 `resolved` 组**：成员归属是派生规则，同一阶段在不同 profile / 几何下
   会激活不同集合——施工阶段是"显式计划"，不能依赖派生。
3. **展开后含壳 / 实体时静默只取杆件**：用户会以为壳也参与了阶段化；结果看起来
   正常但少了一片刚度。必须点名拒绝并给替代方案。
4. **在求解器里按组展开**：求解器的输入是 IR；IR 里放文档级组引用会逼每个求解器
   （含第三方）理解编组语义，正是 ADR-0022 §二否掉的"IR 内带阶段表"的另一条路。

## 后果

- `StagedConstructionStage` 增加两个可选字段；旧文档逐位不变（字段不出现）。
- 派生对按组文档产出与手写 id 文档**逐位相同**的 IR / 哈希 / 求解结果。
- 客户端 `stages.js` 从 v4 工况读阶段（此前仍读已删除的 `documentStages`），
  展开组并如实标注无法展开的原因；模型树阶段行计数用展开结果。
- 工况对话框显示可用显式编组清单（id · 名称 · 成员数），未知 / `resolved` /
  空 / 壳-实体组在保存前给出可读错误（服务端仍会再拦一道）。
- 测试：新增 analysis 11 条、model 5 条、client 8 条、femrs 真机 2 条；
  真机验收 `p116-acceptance.mjs` 51/51 PASS。
