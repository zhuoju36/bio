# 结构文档 v10 + Link 能力套件实施契约（并行子代理共享事实源）

> 状态：实施中（2026-12-31；2027-01-02 修订：移除当前 v10 的成员级 `stiffness` 兼容输入）
> 本文是 v10 文档契约、Link 属性模型、内核扩展 API 与 S2K 映射的统一口径。
> 所有子代理必须遵守本文的字段名、语义与文件边界；需要偏离时先报告。
> 关联 ADR：ADR-0099（v10 版本门与迁移）、ADR-0100（Link 契约）、
> ADR-0101（非线性 Link 与非线性时程）、ADR-0102（S2K Link 全套表）。

## 1. 文档版本与迁移

- `FORMAT_VERSION` 从 9 升到 **10**；`FORMAT_VERSION_COORDINATE = 6`、`CONVENTIONS = 'bio/v2'` 不变。
- 仅允许 **v9 → v10** 单向无损迁移；`formatVersion <= 8` 或非数字仍报 `format-version-unsupported`。
- 迁移必须是纯函数、集中在一处（建议 `packages/bio-struct-analysis/src/upgrade-v10.ts`，由 `index.ts` 导出），所有打开入口不得旁路：
  - `formatVersion === 10`：直接校验；
  - `formatVersion === 9`：应用迁移后再按 v10 校验；
  - 迁移只做确定性字段改写，不重算几何、不四舍五入、保持 id 与数组顺序。
- 迁移规则：
  1. `formatVersion: 10`；
  2. 所有 `shape: 'I'` 的 frame section part 补
     `bottomFlangeWidth = flangeWidth`、`bottomFlangeThickness = flangeThickness`；
  3. 所有满足「`kind: 'link'` 且没有 `linkPropertyId`、有 `stiffness`」的构件：生成一条
     `type: 'linear'` 的 `linkProperties` 条目（`id = 'linkprop-<memberId>'`，
     `name = 'Link <memberId>'`，`directions` 由 6 个刚度映射为 U1,U2,U3,R1,R2,R3，
     `effectiveStiffness = stiffness[i]`），给构件写 `linkPropertyId` 并**删除 `stiffness`**；
     若文档已有 `linkProperties` 则合并，id 冲突时改用 `linkprop-<memberId>-2` 等确定性后缀。
  4. 其余字段原样保留。
- 迁移入口同样处理历史上曾写出的 v10 内联六刚度（早期 v10 界面会写出）：能转换的生成 `linear` 属性并写 `linkPropertyId`、删除 `stiffness`；已有 `linkPropertyId` 时只删除遗留 `stiffness`；非法数据留给当前 v10 校验器拒绝。该转换只服务历史数据，不是当前 v10 输入兼容。
- 首次保存 v10 前自动保留只读备份 `project.v9.bak.json`（已存在则不覆盖），由保存路径实施。
- **当前 v10 每个 Link 都必须有非空且存在于 `linkProperties` 的 `linkPropertyId`**，不再接受成员级 `stiffness`。校验器对缺失报 `member-link-property-required`，对出现 `stiffness` 报 `member-link-stiffness-not-applicable`（均为 error）；不再有 `member-link-property-stiffness-ignored` warning 或 `member-stiffness-invalid` / `member-stiffness-negative` / `member-stiffness-all-zero` 分支。
- `/api/struct/links`、AI 工具 `struct.add_link` / `struct.update_link` 同样要求 `linkPropertyId` 并拒绝 `stiffness`；`struct.update_link` 的 `clear` 枚举不含 `stiffness` / `linkPropertyId`（唯一属性引用不能清除）。
- v6 只读投影为了输出旧格式仍可能写成员级 `stiffness`，那只是历史视图，不是当前 v10 输入兼容。

## 2. v10 文档数据契约（TypeScript）

### 2.1 工字型截面（不等翼缘）

```ts
export interface IShapePart extends SectionPartBase {
  readonly shape: 'I'
  readonly height: number
  /** 上翼缘宽（= SAP t2） */
  readonly flangeWidth: number
  /** 上翼缘厚（= SAP tf） */
  readonly flangeThickness: number
  readonly webThickness: number
  /** 下翼缘宽（= SAP t2b），v10 起必填 */
  readonly bottomFlangeWidth: number
  /** 下翼缘厚（= SAP tfb），v10 起必填 */
  readonly bottomFlangeThickness: number
}
```

几何约束（校验器/库/UI/S2K 共用同一组）：
- 六个尺寸均为有限正数；
- `flangeWidth >= webThickness`、`bottomFlangeWidth >= webThickness`；
- `height - flangeThickness - bottomFlangeThickness > 0`。

派生语义：形心按真实上下翼缘与腹板面积一次矩计算（形心偏移进 `centroidOffset`），`A/Iv/Iw/J`、
剪切面积、宽高包络、fiber 离散、taper 插值、组合截面均按真实上下翼缘；上下同为上翼缘旧值的
对称 I 结果与 v9 逐位一致。

### 2.2 Link 属性库（`linkProperties`）

```ts
export const LINK_PROPERTY_TYPES = [
  'linear',
  'coupled-linear',
  'multi-linear-elastic',
  'multi-linear-plastic',
  'gap',
  'hook',
  'damper',
  'plastic-wen',
  'rubber-isolator',
  'high-damping-rubber-isolator',
  'friction-isolator',
  'tc-friction-isolator',
] as const
export type LinkPropertyType = (typeof LINK_PROPERTY_TYPES)[number]

export const LINK_DOFS = ['U1', 'U2', 'U3', 'R1', 'R2', 'R3'] as const
export type LinkDof = (typeof LINK_DOFS)[number]

export interface LinkCurvePoint {
  readonly displacement: number // m 或 rad
  readonly force: number        // N 或 N·m
}

export interface LinkDirectionalProps {
  /** SAP Fixed=Yes：该自由度相对变形被固结（内核按强约束实现，不能假装 k=0）。 */
  readonly fixed?: boolean
  /** 线性有效刚度（SAP Effective Stiffness；线性分析/模态/反应谱/线性时程使用）。 */
  readonly effectiveStiffness: number
  /** 线性有效阻尼（SAP Effective Damping；缺省 0）。 */
  readonly effectiveDamping?: number
  /** SAP Nonlinear=Yes：非线性分析使用非线性本构（线性分析仍用 effective*）。 */
  readonly nonlinear?: boolean
  /** 非线性初始/弹性刚度 k（缺省取 effectiveStiffness）。 */
  readonly stiffness?: number
  /** Damper 黏滞系数 C（N·(s/m)^α 或 N·m·(s/rad)^α）。 */
  readonly damping?: number
  /** Damper 速度指数 α（缺省 1）。 */
  readonly dampingExponent?: number
  /** multi-linear-elastic / multi-linear-plastic 曲线点列（位移严格升序）。 */
  readonly curve?: readonly LinkCurvePoint[]
  /** multi-linear-plastic 滞回模型。 */
  readonly hysteresis?: 'kinematic' | 'takeda' | 'pivot'
  /** Gap / Hook 初始开口（U: m；R: rad）。 */
  readonly opening?: number
  /** 塑性类型：屈服强度 Fy（N 或 N·m）。 */
  readonly yieldStrength?: number
  /** 塑性类型：屈服后刚度比 α。 */
  readonly postYieldStiffnessRatio?: number
  /** Plastic (Wen)：屈服指数 n（缺省 1）。 */
  readonly yieldExponent?: number
  /** 滞回退化参数（缺省 0/1，按类型文档）。 */
  readonly stiffnessDegradation?: number
  readonly strengthDegradation?: number
  /** 摩擦摆隔震参数（friction-isolator / tc-friction-isolator）。 */
  readonly radius?: number
  readonly frictionCoefficientSlow?: number
  readonly frictionCoefficientFast?: number
  readonly rateParameter?: number
  readonly uplift?: boolean
  readonly upliftClearance?: number
  /** T/C 摩擦摆 / 抗拉参数。 */
  readonly tensionStiffness?: number
  readonly tensionYieldStrength?: number
}

export interface LinkPropertyDef {
  readonly id: string
  readonly name: string
  readonly type: LinkPropertyType
  /** 平动质量 kg（SAP Mass）。缺省 0。 */
  readonly mass?: number
  /** 自重 N（SAP Weight）。缺省 0。 */
  readonly weight?: number
  /** 转动惯量 [rx, ry, rz] kg·m²。缺省 [0,0,0]。 */
  readonly rotInertia?: readonly [number, number, number]
  /** 剪切变形参考长度 DefLength（m）。 */
  readonly defLength?: number
  /** 参考面积 DefArea（m²）。 */
  readonly defArea?: number
  /** P-Delta 参数 [PDM2I, PDM2J, PDM3I, PDM3J]（SAP Link 01 - GENERAL 四项）。 */
  readonly pDelta?: readonly [number, number, number, number]
  /** 6 个局部自由度上的方向属性。 */
  readonly directions: Partial<Record<LinkDof, LinkDirectionalProps>>
  /** coupled-linear：6×6 对称刚度矩阵（行主序 36 个数，局部系）。 */
  readonly coupledStiffness?: readonly number[]
  /** coupled-linear：6×6 对称阻尼矩阵（行主序 36 个数）。 */
  readonly coupledDamping?: readonly number[]
  /** 频变属性（steady-state 使用）。 */
  readonly frequencyDependent?: LinkFrequencyDependentProps
}

export interface LinkFrequencyDependentProps {
  readonly frequencies: readonly number[] // Hz，严格升序
  readonly stiffness: readonly (readonly number[])[] // 每频率 36 个（6×6 行主序）
  readonly damping: readonly (readonly number[])[]   // 每频率 36 个
}
```

规范写盘时 `linkProperties` 为**可选**顶层字段（无 Link 属性的旧文档仍可打开）；
`ProjectDocumentV8.linkProperties?: readonly LinkPropertyDef[]`；`id`、`name` 均唯一。

### 2.3 Link 构件字段

`DocumentMemberV8`（`kind: 'link'`）新增/变更：
```ts
readonly linkPropertyId?: string   // v10 当前必须给出非空且存在于 linkProperties 的 id（校验器强制）
readonly beta?: number             // Link Angle（局部 1 轴旋转角，弧度；v10 对 link 生效）
readonly linkAxes?: LinkLocalAxes  // 零长/显式局部轴：提供局部 x、y 方向（右手 z=x×y）
readonly linkGround?: boolean      // 1-joint 落地 Link：joints 长度 1，该 joint 为 i 端，j 端接地
```

```ts
export interface LinkLocalAxes {
  readonly x: Point3 // 局部 1（u）轴方向向量（非零）
  readonly y: Point3 // 局部 2（v）轴方向向量（非零，且与 x 不平行；内核正交化）
}
```

`MEMBER_JOINT_COUNTS_V7.link` 允许 `[1, 2]`（1 仅当 `linkGround === true`）。1-joint 规则：
`joints` 只有一个 joint 时它就是 i 端，j 端为地；`linkGround` 必须为 true。
零长 Link 用两个**不同 joint id 同坐标**表达（v7/v8 的 joints 是一等实体，允许同坐标不同 id；
派生不得把它们合并）。

局部轴语义（与 SAP 一致）：
- 2 节点非零长：local 1 = unit(p2-p1)；local 2/3 由 SAP frame 规则确定，`beta` 绕局部 1 轴旋转；
- 零长：若给 `linkAxes` 使用之（再叠加 `beta` 绕局部 1 轴旋转），否则 local=全局(X,Y,Z)（`beta` 绕 X）；
- 1 节点落地：用 `linkAxes`/`beta` 定义方向，缺省全局轴。

## 3. 内核（fem-rs）扩展 API 约定

> 所有新能力必须同时经 `FemModel`（wasm）与 sidecar v2 op 暴露，并把能力项加入 sidecar capabilities；
> 旧 `addLink` 与旧 `solveTransient` 签名/结果对既有模型逐位不变。

1. **线性 Link 扩展**（新增 `addLinkEx(id, n1, n2, paramsJson)`）：
   `paramsJson` 形如
   `{ "k":[6],"c":[6],"beta":0,"axes":[ [x,y,z]×3 或 9 个数 ], "mass":0,"rotInertia":[3],"pDelta":[4],"coupledStiffness":[36],"coupledDamping":[36] }`
   - `k` 兼容旧 6 对角；有 `coupledStiffness` 时用完整 6×6 局部刚度（`K_global = Rᵀ K_local R`）；
   - `beta`/`axes` 明确局部轴；零长且显式轴时按轴旋转；
   - `mass/rotInertia` 参与动力质量矩阵；`c` 为 6 对角黏滞阻尼系数；
   - 约束：`k`/`c` 非负有限；`coupledStiffness`/`coupledDamping` 对称且半正定（或在容许负对角时按 SAP 风格警告）。
2. **固定自由度**：`fixed` 用约束（使两节点该自由度相对位移为 0）实现，而不是巨刚度。
   （可在核内按 MPC/合并自由度或专用约束实现；必须保证不破坏既有 `addMPC` 语义。）
3. **非线性 Link**（新增 `addNonlinearLink(id, n1, n2, type, paramsJson)`）：
   `type ∈ { 'multi-linear-elastic','multi-linear-plastic','gap','hook','damper','plastic-wen','rubber-isolator','high-damping-rubber-isolator','friction-isolator','tc-friction-isolator' }`；
   `paramsJson` 至少包含 `{ "directions": {...}, "mass":0, "rotInertia":[...], "beta":..., "axes":..., "pDelta":... }`
   （directions 与 §2.2 `LinkDirectionalProps` 同字段）。内核依据 `directions[dof]` 逐自由度构造本构；
   线性分析用 `effectiveStiffness/effectiveDamping`，`nonlinear: true` 且非线性分析时用非线性本构。
4. **非线性时程积分器**（新增 `solveNonlinearTransient(dt, steps, rayleighMass, rayleighStiffness, alpha, maxIter, tolerance)`）：
   - 算法：HHT-α（`α∈[-1/3,0]`；`α=0` 退化为梯形 Newmark），Newton-Raphson 每步迭代收敛，
     不收敛时时间子步二分（rollback `revert()`），最小步长仍不收敛返回显式错误；
   - 状态提交：每收敛步 `commit()`，二分回退 `revert()`；
   - 阻尼：`C_eff = C_elem(切线阻尼) + rayleighMass·M + rayleighStiffness·K_elastic`（Rayleigh 刚度项只作用于弹性刚度，
     不用非线性切线）；速度相关单元（Damper）用切线阻尼；
   - 结果至少包含 `time, displacements, velocities, accelerations, reactions?, linkForces?, energy`（与现有
     `TransientResultJs` 兼容，扩展字段可新增）。
5. **稳态谐波**（新增 `solveSteadyState(frequencies, optionsJson)`）：频率域复阻抗/复刚度求解，支持
   `frequencyDependent` 的 Link 属性（各频率 6×6 K、C 矩阵）；返回各频率复位移幅值/相位（或实/虚部）。
6. **版本**：fem-rs workspace 版本 `0.3.10 → 0.4.0`（Cargo.toml 与各 crate 同步；如仓库用 workspace.package.version 则改一处）。
7. **测试**：每类本构至少一个单自由度/手算解析解对拍；非线性时程收敛与回退测试；旧模型回归逐位不变（baseline hash）。

## 4. 分析类型与 `ke/ce` 规则

- `linear-static` / `modal` / `response-spectrum` / 线性 `time-history`（`linearity: 'linear'` 或缺省）：非线性 Link 按 SAP2000 规则使用
  `effectiveStiffness`、`effectiveDamping`（`ce`）；派生/结果记录 `link-effective-stiffness-used` 警告并在 provenance/UI 标注线性口径，不静默切非线性，也不阻断同一模型中的弹性时程工况。
- `nonlinear-static`：非线性 Link 用非线性本构（Damper 在静力下无速度项，不产生力，需给说明）。
- 非线性 `time-history`（`linearity: 'nonlinear'`）：走 `solveNonlinearTransient` 并对 `nonlinear: true` 方向启用非线性本构；中震/大震及减隔震验算的硬门禁由设计/规范插件校验 provenance 实施（见修订后的 ADR-0101 D8）。
- 1-joint 落地 Link：按 §2.3 规则实现（线性可用节点弹簧或虚拟固定节点；非线性需内核支持）。

## 5. S2K 映射（v10）

- Link 表：
  - `CONNECTIVITY - LINK`、`LINK PROPERTY ASSIGNMENTS`；
  - `LINK PROPERTY DEFINITIONS 01 - GENERAL`、`02 - LINEAR`、`03 - MULTILINEAR`、`04 - DAMPER`、`05 - GAP`、
    `06 - HOOK`、`07 - RUBBER ISOLATOR`、`08 - SLIDING ISOLATOR`、`09 - PLASTIC (WEN)`、`10 - PLASTIC (KINEMATIC)`；
  - `LINK FREQUENCY DEPENDENT PROPERTIES 01 - GENERAL`、`02 - DETAILS`；
  - 局部轴/高级轴相关列/表（以真实 SAP 导出为准）；1-joint Link（`LinkJoints`/`Joint` 列）。
- 未知 LinkType / 缺分表 / 非法参数：导入报告明确列出（Link 名、类型、原因），不得静默按普通线性弹簧导入；
  需要 fail-closed 的新增错误码在 ADR-0102 定义。
- 导入的 Link 属性写为 `linkProperties`，构件写非空 `linkPropertyId`；导出反向。导出只为可导出的 `linkPropertyId` 写属性定义：不再为只有旧 `stiffness` 的连接合成 `linear` 属性，也不内联导出；`linkPropertyId` 缺失 / 不可导出按现有错误 / 跳过语义处理。
- 不等翼缘：`t2b/tfb` 读写（缺两列按等翼缘 + info warning；只缺一列按畸形告警）；SD Section 单 I 保真。
- 导出的 S2K 必须能被自身导入 round-trip 且参数等价。

## 6. 文件边界（并行工作分配）

- **fem-rs 仓库**：由 fem-rs 子代理独占；bio 侧只改 `packages/bio-struct-solver-femrs` 与依赖 fem-rs 版本处。
- **bio-struct-analysis**：由 v10-core 子代理独占（document.ts、validate-document.ts、迁移、libraries、fiber-section、
  element-types、model.ts、index.ts、其测试）。`examples/bio-demo-web/src/document.ts` 的 `normalizeOpenDocument`
  也由 v10-core 负责（迁移门统一入口）；其他 `normalizeOpenDocument` 调用方随后各自更新。
- **bio-struct-model**：由 model 子代理负责（derive.ts、section-props.ts、store.ts 版本门、其测试）。
- **bio-struct-solver-femrs**：由 model/solver 子代理负责（solver.ts、新的非线性时程/稳态入口、测试）。
- **examples/bio-demo-web**：S2K 由 s2k 子代理负责（s2k-import.ts、s2k-export.ts 及测试）；版本门/保存备份由 v10-core 或
  后续 version-gate 负责；server 路由/工作区保存由后续子代理负责。
- **workbench client / struct plugin UI / definitions / AI tools**：由 UI/AI 子代理负责。
- **设计插件 / 工程量统计 / 绘图**：由设计子代理负责。
- **ADR / 文档**：由 ADR 子代理负责（docs/adr、docs/plans、schema 文档）。

子代理禁止：`git push`、重启/停止 5199 服务、安装网络依赖、修改别人边界内文件。可本地 `git commit`（仅 fem-rs 与
bio 各自由 lead 整合时提交；bio 侧请先不 commit，保持改动供 lead 审查；fem-rs 可本地 commit）。若必须改边界外文件先报告 lead。
