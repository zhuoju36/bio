# ADR-0106：节点附加质量改为结点属性

状态：已实施（2026-01-02）。

## 背景与动机

在 ADR-0105 附近，节点附加质量（设备、水箱等的集中质量 / 转动惯量）放在命名质量源的
`massSources[].addedMasses` 里，锚点是**构件端点**。这带来三个问题：

1. 设备质量是**结点**的物理属性，不是某条质量源或某条荷载样式的属性；同一结点换一个
   质量源就丢质量，语义上说不通；
2. `addedMasses` 与支座 / 弹簧 / 局部系这些结点属性分处两个入口，用户要记住"质量在
   定义 → 质量源，约束在节点 → 指定"；
3. `selfWeight=false` 时质量源没有转出质量就被判为空源，实际结点质量可能已经撑起模型。

用户裁决：附加质量作为**结点属性**，与支座约束 / 弹簧并列，入口放在节点 Ribbon 的
「指定」按钮组。

## 决策

### 1. 文档层

`Joint` 新增可选字段：

```ts
export interface Joint {
  readonly id: number
  readonly coords: Point3
  readonly name?: string
  readonly csys?: LocalAxes
  readonly support?: JointSupport
  /** 附加集中质量 [mX,mY,mZ,rX,rY,rZ]，kg / kg·m²。 */
  readonly mass?: SixDof
}
```

- 6 个分量：前三个平动质量（kg），后三个转动惯量（kg·m²）；有限非负、至少一个非零；
- 分量按模型自由度解释，**不随 `Joint.csys` 旋转**（与支座 / 荷载的局部系语义不同：
  mass 是模型自由度上的对角集中质量，不是可转到局部系的力 / 刚度）；
- 删除结点即删除其附加质量（与其他结点属性一致）；
- 质量源 `MassSourceDef` **删除 `addedMasses`**（同时删除 `AddedNodalMass` 类型）。
  旧文档 / 旧客户端仍带 `addedMasses` 时由 `massSourceDefinitionIssues` 报
  `mass-source-added-moved`，显式指向 `Joint.mass`，绝不静默丢弃质量。

校验的唯一实现放在 `packages/bio-struct-analysis/src/joint-mass.ts`（`jointMassIssues`）：
文档校验、store 写入口、IR 校验共用同一份规则。

### 2. 质量语义

- `Joint.mass` 是**模型级输入**：对全部模态 / 时程 / 反应谱工况生效，**不依赖**
  `spec.massSourceName`；
- `MassSourceDef.selfWeight` 只控制材料密度质量，不再控制结点附加质量；
- 静力 / 屈曲不装配质量矩阵，不消费 `Joint.mass`（与质量源一致）；
- `loadPatterns` 转出的质量仍在质量源里，按结点累加到 `CaseMassSource.nodalMasses`；
  与 `Joint.mass` 在求解器里**叠加**，不是覆盖。

### 3. IR 与求解器

`AnalysisNode` 新增可选字段 `mass?: readonly [number, number, number, number, number, number]`；
派生把 `Joint.mass` 原样写入对应分析结点（v7：按 joint 身份，不与其它 joint 按坐标合并）。

求解器装配质量矩阵时：

1. 先对每个带 `mass` 的 `AnalysisNode` 逐分量调用 femrs `addNodalMass(node, comp, value)`；
2. 再把该工况 `massSource.nodalMasses` 的条目累加进去；
3. `selfWeight=false` 只把单元密度清零，不影响上述结点质量；
4. 3 自由度模型给出非零转动分量由 IR 校验 /
   `#applyNodalMasses` 显式拒绝；固定自由度上的质量不进入自由自由度质量矩阵。

内核 `add_nodal_mass` 仍是集中质量累加（`nodal_mass[pos][comp] += mass`），最终进入
**对角质量矩阵**；不产生平动—转动耦合、不把平动质量换算成 `m·r²`。

### 4. 写入入口与前端

- store：`setJointMass(id, mass | undefined)`（一步撤销；`undefined` 清除；写入后让旧结果过期）；
- REST：`PATCH /api/struct/joints/:id` 与 `POST /api/struct/joints/batch-update` 的 patch
  新增 `mass` 字段（`null` 清除）；
- 前端：节点页签「指定」组新增「附加质量」命令（`struct.assign.joint-mass`），打开
  `openJointMassAssignDialog`；6 个输入框，空串 = 0，全 0 = 清除，多选统一为第一行的值；
- 属性面板只读回显当前 `Joint.mass`（没有独立质量实体 / id）；
- 复制 / 合并 / 拆分：附加质量随结点属性复制（由 `copySupports` 控制，和支座一样——
  "只复制几何"时副本不带质量）；合并时两边都有且不一致拒绝；拆分时原结点保留、
  新结点不继承（与支座 / 局部系一致）；
- `struct.list_joints` 输出 `mass`；AI 工具新增 `struct.set_joint_mass`
  （`mass` / `remove:true`），并同步手册。

### 5. 明确不做

- 不保留 `massSources[].addedMasses` 的双真相 / 兼容读取；
- 不做偏心附加质量 / 质量惯性耦合；需要转动惯量的场景直接给 `rX/rY/rZ`；
- 不在本轮扩展 S2K / IFC 的节点质量往返（未覆盖的导入 / 导出路径如果将来需要，
  另行按 ADR 契约标识 warning，不静默丢）。

## 影响

- 旧的 `massSources[].addedMasses` 会被显式拒绝；文档需要把每条 `(member, end, components)`
  迁到对应 joint 的 `mass`（同一个 joint 多条原附加质量需先在文档层求和为一条）；
- 现有质量源只保留 `selfWeight` / `loadPatterns`；`selfWeight=false` 且无样式转质量不再
  是质量源本身的错误，是否"全零质量"由 IR 校验 / 求解器按 `Joint.mass` 与样式质量
  的实际贡献判断；
- `inputHash` 通过 `AnalysisNode.mass` 覆盖结点质量，改质量一定让旧结果过期。
