# ADR-0057：支座改为结点属性 + 结点局部坐标系 + 节点荷载去位置

状态：已实施（2026-12-15 回写；joint support / nodeAxes、AI 工具与属性面板均已落地）。

## 背景与动机

v7 已经把结点（`joints`）提升为一等实体，但支座仍是独立实体数组（`supports[]`，
每条带 `id` + `joint`），局部坐标系挂在**支座**上（`SupportV7.axes`）。这带来三个问题：

1. 支座有独立身份却**没有独立生命周期**——删结点要先去删支座，语义上支座只是结点的一个属性；
2. 局部坐标系挂在支座上，**没有支座的结点无法定义局部系**，结点荷载 / 强制位移也无从表达局部方向；
3. 节点荷载的编辑入口仍带"位置"（构件 + 端部 i/j），而节点荷载**没有位置概念**——
   它作用在结点上，不是构件上的某个点。

## 决策

### 1. 文档层（`packages/bio-struct-analysis/src/document.ts`）

```ts
/** 局部坐标系：三行 = 局部 x/y/z 轴在全局中的方向余弦（右手单位正交基）。 */
export interface LocalAxes { readonly x: Vector3; readonly y: Vector3; readonly z: Vector3 }

/** 结点上的支座属性；缺省 = 自由结点。 */
export interface JointSupport {
  readonly preset: SupportPreset
  readonly fixed?: number
  readonly springs?: SixDof
  readonly settlement?: SixDof
}

export interface Joint {
  readonly id: number
  readonly coords: Point3
  readonly name?: string
  /** 结点局部坐标系；缺省 = 全局坐标轴。 */
  readonly csys?: LocalAxes
  /** 支座；缺省 = 自由结点。删除结点即删除支座。 */
  readonly support?: JointSupport
}
```

- **删除** `ProjectDocumentV7.supports` 与 `SupportV7`（支座不再是独立对象）。
- v6 形状的 `Support`（`target: member-end` + `axes`）**保留**：它是
  `documentV7FromV6Shape` 的输入形状与 `toV6View` 的输出形状。
- 命名收敛：`SupportAxes` → `LocalAxes`，`isSupportAxesShape` → `isLocalAxesShape`，
  `supportAxesResiduals` → `localAxesResiduals`，`SUPPORT_AXES_TOLERANCE` → `LOCAL_AXES_TOLERANCE`
  （全仓统一改名，不留别名——两套名字就是两套真相）。
- **节点荷载 / 强制节点位移去位置**：`NodalLoadV7` / `DisplacementLoadV7` 只保留
  `joint` + 力学分量；任何 `member` / `end` / `at` / `t` / `position` 语义一律删除，
  `LoadAnchorV7`（含 `{kind:'member', member, t}` 预留）一并删除。

### 2. 文档层语义（用户可见，必须写进类型注释与 AI 工具说明）

| 对象 | 分量含义 |
|---|---|
| `Joint.support.fixed / springs / settlement` | 结点有 `csys` → **局部系**；否则全局 |
| `NodalLoadV7.components`（fx…mz） | 结点有 `csys` → **局部系**；否则全局 |
| `NodalLoadV7.direction: 'gravity'` + `q` | **恒全局**（重力方向与坐标系无关） |
| `DisplacementLoadV7.components`（ux…rz） | 结点有 `csys` → **局部系**；否则全局 |

旋转口径（全局 ↔ 局部）：`R` 的三行是局部轴在全局中的方向余弦，
`v_global = Rᵀ·v_local` = `c_x·x + c_y·y + c_z·z`；力与力矩同为向量，
右手单位基（det = +1）下力矩按同一变换旋转。

### 3. IR（`packages/bio-struct-analysis/src/model.ts`）

```ts
export interface NodeLocalAxes { readonly node: number; readonly axes: LocalAxes }
export interface AnalysisModel { …; readonly nodeAxes?: readonly NodeLocalAxes[] }
```

- **删除** `Restraint.axes`。
- IR 语义**与 femrs 内核逐条一致**（不引入第二套换算）：
  - `Restraint.fixed / springs / settlement`、`LoadCase.prescribedDisplacements[].values`
    ——结点在 `nodeAxes` 中 → **局部系**，否则全局；
  - `LoadEntry`（结点集中力）——**恒全局**。
- `nodeAxes` 必须参与 `inputHash`（换轴 = 换输入，旧结果失效）。
- IR 校验（`validate.ts`）：结点必须存在；形状 / 单位 / 正交 / 右手（容差
  `LOCAL_AXES_TOLERANCE`）；与纯板 / 纯膜互斥、与实体单元互斥（沿用现有 code，
  数据源从 `restraint.axes` 改为 `model.nodeAxes`）。

### 4. 派生（`packages/bio-struct-model/src/derive.ts`）

- v7 投影（`derivationDocumentFromV7`）：
  - 支座来源改为 `joints[].support`（锚点仍是"构件端点"反查；结点不是任何构件端点时
    **保持显式失败**，文案改成"结点 N 的支座…"）。
  - **结点荷载分量在投影时旋转到全局**（IR / 内核的结点力恒全局）；
    `direction:'gravity'` 不动。
  - **强制位移分量原样透传**（局部语义交给内核）。
  - `joints[].csys` 汇总成 IR `nodeAxes`（分析结点编号 == joint id）。
- v6 链（`deriveAnalysisModel`）：`Support.axes` → IR `nodeAxes`（按结点去重；
  同一结点出现不一致的轴 → **显式失败**，保留既有守卫，只是数据源换了）。
- 派生内部所有 `restraint.axes` 相关守卫（solid / plate-membrane / 路径能力）改为读
  `model.nodeAxes`。

### 5. 求解适配层（`packages/bio-struct-solver-femrs`）

- `#nodeAxesOf` 改为读 `model.nodeAxes`：形状 / 单位 / 正交 / 右手独立复检，
  结点必须存在；"同一结点多套轴"的守卫**删除**（数据结构已保证唯一）。
- 顺序不变：`setNodeAxes` → `fixNode` / `setConstraint` / `addSpring` →（工况级）
  prescribed displacement。
- 路径守卫（阶段化 / 非静力 / plate-membrane / solid / WASM 缺 `setNodeAxes` 导出）
  全部改为基于 `model.nodeAxes`。
- **不**旋转结点荷载（IR 已是全局）。

### 6. Store（`packages/bio-struct-model/src/store.ts`）

- **删除** `supportsV7()` / `addSupportV7()` / `updateSupportV7()` / `removeSupportV7()`
  / `#assertSupportV7Definition()`。
- **新增**：
  - `setJointSupport(id, support: JointSupport | undefined)` —— 力学守卫复用
    `#assertSupportMechanics`（去掉 `axes` 参数）；
  - `setJointCsys(id, csys: LocalAxes | undefined)` —— 形状 / 单位 / 正交 / 右手守卫；
  - `addJoint(coords, options?: { name?, csys?, support? })`、`addJoints(...)` 同口径；
  - `setJointName(id, name | undefined)` —— 名称只用于显示，**不让结果过期**。
- `removeJoint`：引用检查**不再包含支座**（支座随结点一起消失）；构件 / 荷载 / 编组 /
  刚性连接引用仍然拦截。
- `joinJoints(target, source)`：`target` 无 `support` 则继承 `source` 的；两者都有且
  不同 → 整批拒绝（显式错误）。`csys` 同理。
- `splitJoint`：原结点保留 `support` / `csys`，**新结点不继承**（凭空多一个支座是错的），
  并在返回值 notes 里提示。
- 复制 / 阵列 / 变换 / 镜像：
  - 复制结点时**连同 `csys` + `support` 一起复制**（属性随结点走）；
    副本结点与已有结点合并（1e-6 m）时**不覆盖**已有结点的属性；
  - `counts.supports` 语义改为"复制的带支座结点数"，`copySupports` 选项保留；
  - 旋转 / 平移：`csys` 三行按旋转矩阵变换（平移不变）；
  - **镜像**：反射后三行取反 `z` 行以恢复右手性（det = +1），
    并在 `warnings` 里显式提示"局部 z 分量符号与原件相反"。
- `MemberCascadeRemoval.supports` 等构件级联汇总保持恒空（支座锚结点，不属于构件引用）。

### 7. 校验器（`validate-document.ts`）

- v7 校验器：`supports` 段整体迁移到 `joints[].support`（`support-*` code 保留，
  `subject` 用 joint id）；新增 `joint-csys-invalid` / `-not-unit` / `-not-orthogonal` /
  `-left-handed`；`support-axes-plate-membrane-unsupported` →
  `joint-csys-plate-membrane-unsupported`（判据：文档含纯板 / 纯膜面 **且** 任一结点有 `csys`）。
- `nodal-load-conflict` 的"合并合力"必须先把各条分量旋转到全局再求和。
- v6 校验器不动（v6 形状 + `toV6View` 展开）。

### 8. `migrate-document.ts`

- `documentV7FromV6Shape`：v6 `supports[]` → 目标 joint 的 `support`（`axes` 写入该 joint 的
  `csys`）；同一 joint 出现多条 v6 支座 → 显式 issue（不静默取其一）。
- `toV6View`：`joints[].support` → `supports[]`（`target: member-end`，需要 joint→端点反查；
  无法反查 → 显式 error issue）；`csys` → 该支座的 `axes`；**有 `csys` 但无 `support` 的结点**
  → `view-joint-csys-not-representable`（warning，v6 形状无法表达，派生仍按 v7 用它）；
  结点荷载 / 强制位移在视图里**旋转回全局**（v6 语义是全局）。

### 9. HTTP / AI 工具 / UI

- 删除 `POST/PATCH/DELETE /api/struct/supports`；结点属性走结点更新端点
  （`{ name?, coords?, csys?, support? }`，`support` / `csys` 传 `null` = 清除）。
- AI 工具：`struct.add_support` / `struct.update_support` / `struct.delete_support`
  **删除**；新增 `struct.set_joint_support`（`{ joint, support | null }`）与
  `struct.set_joint_csys`（`{ joint, csys | null }`）；AI 工具手册同步重新生成。
- 节点荷载 / 强制位移的**所有编辑入口去掉"位置 / 端部 i-j"**：
  - 服务端 `loads.ts`：`memberIds` / `surfaceIds` 目标对 `nodal` / `displacement`
    **显式拒绝**（"节点荷载没有位置概念，请选结点"），只接受 `jointIds`；
  - 客户端对话框 / `load-target.js`：删除位置行与端部选择；
  - AI 工具 `struct.add_load` 的 schema 与说明删除 `member` / `end` 位置语义。
- UI 属性面板：结点页显示 / 编辑**支座**与**局部坐标系**；模型树"支座"节点改为结点属性。
- 视口渲染（`bio-plugin-struct/client`）支座符号的数据源改为 `joints[].support`。

### 10. 数据文件

仓内示例工程与本地工作区 `project.json` 需要一次性折叠 `supports[]` → `joints[].support`
（`axes` → `csys`）。

## 不变量（验收判据）

1. 文档里**没有** `supports` 数组、没有 `SupportV7`、节点荷载 / 强制位移**没有**任何位置字段。
2. 删除结点即删除其支座（无需先删支座）。
3. 结点 `csys` 同时决定：支座分量、节点荷载分量、强制位移分量的坐标系；
   `direction:'gravity'` 恒全局。
4. IR 与 femrs 内核口径一致：约束类量局部、结点力全局；派生是唯一换算点。
5. 非静力路径 / 纯板纯膜 / 实体单元 + `nodeAxes` → 显式失败，不静默按全局算。
6. 每个改动都有 AI 工具 + 手动入口 + 测试（无 AI 工具的功能视为未完成）。
