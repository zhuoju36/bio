# ADR-0104：非零长 Link 剪切位置（`shearDistance` / SAP `DJ`）建模、S2K 往返与旧实现废除

- **状态**：已采纳（待实施，2026-12-31）
- **日期**：2026-12-31
- **影响**：
  - `packages/bio-struct-analysis/src/document.ts` / `validate-document.ts`：`LinkDirectionalProps` 新增可选 `shearDistance?: number`（仅 `U2`/`U3`）；
  - `packages/bio-struct-model/src/derive.ts`：校验并透传 `shearDistance` 至分析 IR；
  - `packages/bio-struct-solver-femrs/src/solver.ts` / `backend*.ts`：向 `fem-rs` 透传 `shearDistance: [dj2, dj3]`，全面采用精确 $B^T K_6 B$ 运动学；
  - `examples/bio-demo-web/src/s2k-link.ts` / `s2k-export.ts`：完整导入/导出 SAP2000 `DJ` 字段，移除旧的「未导入 DJ」告警；
  - `examples/bio-demo-web/src/struct-tools-definitions.ts`、`packages/bio-plugin-struct-workbench/client/link-property-model.js`：AI 工具与 Link 属性弹窗支持读写 `shearDistance`。
- **关联**：fem-rs [ADR-0004](../../../fem-rs/docs/adr/0004-link-shear-location-kinematics.md)；[ADR-0100](0100-link-properties-local-axes-and-s2k-contract.md)；[ADR-0101](0101-nonlinear-link-and-nonlinear-time-history.md)；[ADR-0102](0102-s2k-link-roundtrip-and-acceptance.md)。

## 背景

1. **力学缺陷（`F-C9`）**：旧版 `fem-rs` 的全部 Link 实现均按零长点弹簧 $d = u_j - u_i$ 计算，没有剪切位置力臂耦合。当 Two-Joint Link 长度 $L > 0$（如有物理高度的隔震支座、非零长阻尼器/连梁）时，剪力 $V_2$/$V_3$ 不会在两端产生平衡弯矩（违反自由体静力平衡 $\sum M = 0$），且刚体转动会产生虚假剪力（违反刚体位移不变性）。
2. **S2K 缺口**：现行 [s2k-link.ts](../../examples/bio-demo-web/src/s2k-link.ts) 已识别 SAP2000 表格中的 `DJ` 列，但因 v10 `LinkDirectionalProps` 缺少对应字段，只能发出告警并丢弃该几何偏移，导致导入的非零长支座无法与 SAP2000 对拍。

`fem-rs` [ADR-0004](../../../fem-rs/docs/adr/0004-link-shear-location-kinematics.md) 已决策：**彻底舍弃旧错误实现，不保留向后兼容路径**，所有 Link 单元统一切换到刚臂-弹簧运动学矩阵 $B$（$K_{\text{loc}} = B^T K_6 B$，$f_{\text{loc}} = B^T q$）。本 ADR 规定 Bio 侧数据契约、校验、S2K 往返、求解桥接与 UI/工具口径。

## 决策

### 1. 文档契约（v10 向后兼容的可选字段，不升级文档主版本号）

在 `LinkDirectionalProps` 中新增可选字段：

```ts
export interface LinkDirectionalProps {
  // ...既有字段...
  /**
   * 剪切弹簧距 J 端的距离（米，对应 SAP2000 `DJ2` / `DJ3`）。
   *
   * 仅适用于剪切方向 `U2` 与 `U3`；缺省为 `0`（弹簧位于 J 端，与 SAP2000 默认口径一致）。
   * 零长 Link（L = 0）与 1-Joint 接地 Link 忽略该偏移。
   */
  readonly shearDistance?: number
}
```

校验规则（`validate-document.ts` 与 `derive.ts` 保持同一口径）：
- 若 `shearDistance !== undefined`：
  - 出现在非 `U2`/`U3` 方向（`U1`、`R1`、`R2`、`R3`）时，报 `link-property-field-not-applicable`（`error`）；
  - 不是有限实数时，报 `link-property-value-invalid`（`error`）；
  - 允许任意有限实数（含 `0`、负值或大于构件长度的值），与 SAP2000 一致（只要 $d_i + d_j = L$，静力平衡与刚体不变性恒成立）。

### 2. 全面废除旧零长近似，不设兼容开关

- `bio-struct-solver-femrs` 将 `shearDistance: [directions.U2?.shearDistance ?? 0, directions.U3?.shearDistance ?? 0]` 统一传给 `fem-rs` 的 `addLink` / `addLinkEx` / `addNonlinearLink`；
- **不引入**任何“启用旧点弹簧近似”的选项或兼容开关；
- 非零长 Link 构件（当前 v10 通过 `linkPropertyId` 引用 `linkProperties`，不存在成员级 `stiffness` 简写）同样自动走 `fem-rs` 的精确 $B^T K_6 B$ 运动学（默认 `dj2 = dj3 = 0`）；历史内联数据只经 ADR-0099 的迁移入口转为属性后参与分析。

### 3. S2K 完整往返（`s2k-link.ts` & `s2k-export.ts`）

- **导入（`s2k-link.ts`）**：
  - 在 `U2` / `U3` 方向行读取 `DJ` 字段，按 `scale.lengthToM` 换算为米，写入 `directions[dof].shearDistance`（`DJ = 0` 可省略或写 `0`，与缺省等价）；
  - 移除原有「`v10 的 Link 方向属性没有 DJ 字段，该几何偏移未导入`」告警；
  - 若 S2K 文件在非 `U2`/`U3` 行出现非零 `DJ`，发出 `link-dj-not-applicable` 告警并忽略该字段。
- **导出（`s2k-export.ts`）**：
  - 对 `U2` / `U3` 方向，当 `shearDistance !== undefined && shearDistance !== 0` 时，按 `shearDistance / lengthToM` 写出 `DJ=<值>`（适用于 02–11 各 Link 属性定义表）；
  - 在 `m` 与 `mm` 两种导出单位下均保持 round-trip 精度一致。

### 4. UI 与 AI 工具

- **Link 属性编辑弹窗（`link-property-model.js`）**：
  - 仅对 `U2`、`U3` 方向展示「剪切位置 `dj`（距 J 端，m）」数值输入框（非 `U2`/`U3` 不展示且保存时不写出）；
  - 占位提示明确写明：「默认 0（位于 J 端，对齐 SAP2000）；对称隔震支座可填支座高度的一半 `L/2`」。
- **AI 工具（`struct-tools-definitions.ts`）**：
  - `struct.add_link_property` / `struct.update_link_property` 的方向参数 schema 补充 `shearDistance`（米，仅 `U2`/`U3`）。

### 5. 结果口径变化说明

- **零长 Two-Joint Link（$L = 0$）与 1-Joint 接地 Link**：位移、端力、反力与模态结果**逐位不变**。
- **非零长 Two-Joint Link（$L > 0$）**：
  - 当存在局部剪力 $V_2$/$V_3$ 时，`localEndForces` 与支座反力将如实包含平衡弯矩 $M_{i,3} = -(L - d_{j2})V_2$、$M_{j,3} = -d_{j2}V_2$、$M_{i,2} = +(L - d_{j3})V_3$、$M_{j,2} = +d_{j3}V_3$；
  - 既有非零长 Link 测试（若曾断言剪力下端弯矩为 0 或未考虑转角耦合）应按精确静力平衡口径更新。

## 被否方案

- **把 `shearDistance` 放在构件（`LinkMember`）而不是属性（`LinkPropertyDef`）上**：SAP2000 将 `DJ2`/`DJ3` 定义在 Link Property 的 `U2`/`U3` 方向行中；挂在属性上可直接实现 S2K 一对一无损映射，且避免同一类隔震支座在每根构件上重复填表。
- **默认按中点 $L/2$**：虽然对对称橡胶支座直观，但会导致所有省略 `DJ` 的 SAP2000 模型导入后弯矩分配差一倍；对齐 SAP2000 默认 `0` 并通过 UI 提示对称支座填 `L/2` 更稳妥。

## 实施与验收顺序

1. 审阅并定稿 `fem-rs` ADR-0004 与本 ADR-0104；
2. 先实施 `fem-rs`（`fem-core` 统一 $B^T K_6 B$ + MPC + `sidecar_v2` + `fem-wasm` + 刚体转动 / 静力平衡 / SAP2000 解析对拍测试）；
3. 再实施 `bio`（`document.ts` / `validate-document.ts` / `derive.ts` / `bio-struct-solver-femrs` / S2K 往返 / 弹窗与 AI 工具 + 端到端对拍测试）。
