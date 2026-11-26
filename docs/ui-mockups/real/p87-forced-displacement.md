# P87 按工况的强制节点位移（方案 B）

分支 `feat-forced-displacement`，基线 `main@3b69d6b`，端口 **5157**。
演示服务用 `BIO_DATA_DIR=/tmp/p87-data`、`BIO_WORKSPACE_DIR=/tmp/p87-workspace`；
验收脚本 `p87-acceptance.mjs` 自起服务。本次运行 **51 / 51 PASS**，控制台 0 error、
0 pageerror。

截图：`p87-01-displacement-button.png`（节点荷载组两个大按钮）、
`p87-02-displacement-dialog.png`（锁定类型 + 六分量已填 ux=0.01 / 端部 j）、
`p87-03-results.png`（求解后位移 0.01 m）、`p87-04-undo-redo.png`（撤销/重做后荷载表）。
日志：`p87-verify-log.txt`。

## 1. 为什么是"按工况"的荷载，而不是第二个 `Support.settlement`

`Support.settlement` 是**模型级**边条件：该支座在所有工况里都移动同样的距离
（沉降、安装误差）。而"本工况把柱顶推到 0.01 m"是**加载过程**，不同工况的位移
不同。方案 B 把它放进荷载样式里的 `DisplacementLoad`，随样式 → 工况的 `factor`
缩放，派生进每条工况自己的 `LoadCase.prescribedDisplacements`，**不写进模型级
restraints**。

适配层依据（不改内核）：`FemrsSolver.#solveCase` 每个工况 `new module.FemModel(...)`
重新建模型，再 `#applyRestraints` → `#applyLoads`。强制位移只需在建好模型后、
求解前对每个自由度调用 `setConstraint(node, dof, value)`；内核 `setConstraint`
是覆盖语义。**没有改 femrs / 内核。**

## 2. 文档层 `DisplacementLoad`

```ts
interface DisplacementLoad {
  readonly kind: 'displacement'
  readonly member: number          // 只 frame
  readonly end: MemberEnd          // 'i' | 'j'
  readonly components: {           // 至少一个非零；未给 = 0
    readonly ux?: number; readonly uy?: number; readonly uz?: number  // m
    readonly rx?: number; readonly ry?: number; readonly rz?: number  // rad
  }
}
```

- `Load` 联合新增一支；`DISPLACEMENT_COMPONENT_KEYS` 与结点荷载的 `fx…` **分开
  命名**（位移不是力，避免"0.01 m 当 0.01 N"）；
- 只允许 **frame** 构件端点：面 / 体块角点的转动自由度语义不同，混用会算错方向；
- 文档校验（`validate-document.ts`）错误码：
  `displacement-load-not-frame` / `displacement-load-component-invalid` /
  `displacement-load-empty` / `displacement-load-components-invalid`（以及复用的
  `load-member-missing` / `load-end-invalid` / `load-endpoint-missing`）；
- 同一样式内同一结点 / 自由度的多条位移**不报冲突**：位移是线性边条件，
  0.01 + 0.005 = 0.015 m 有明确物理意义（与结点荷载的 `nodal-load-conflict` 不同）；
- store 入口（`POST /api/struct/loads`）同口径拒绝：缺构件 / 端部非法 / 非有限 /
  六分量全零 / 非 frame；成功的条目只写非零分量（`buildLoadPayload` 省略 0）。

## 3. IR `LoadCase.prescribedDisplacements`

```ts
interface PrescribedDisplacement {
  readonly node: number              // 派生后的结点 id
  readonly values: readonly number[] // 长度 = model.dofs；平动 m、转动 rad
}
interface LoadCase {
  readonly prescribedDisplacements?: readonly PrescribedDisplacement[]
}
```

- `hashAnalysisModel` 用整模型规范化序列化，新字段**自动进哈希**；
  测试断言"有无 / 结点 / 分量值 / 转动分量"都会改变 inputHash；
- `validateAnalysisModel`：
  - `values.length` 必须等于 `dofs`；长度不符显式报错，`dofs = 3` 时文案点名
    "转动分量（rx / ry / rz）无处安放"；
  - 全部有限；全零 → `prescribed-displacement-empty`；
  - 结点必须在 `model.nodes` 里；
  - **同一结点同一自由度的多条不判重**（语义是线性累加，见下）；
  - 非零弹簧 + 强制位移 → `prescribed-displacement-springs-conflict`；
  - 只允许 `linear` / `p-delta`；模态 / 屈曲 / 时程 / 反应谱 / 非线性 / 弧长 /
    阶段 → `prescribed-displacement-analysis-unsupported`（不静默忽略）。

## 4. 累加与覆盖规则（实现并测试）

- **同工况同结点同自由度多来源**：派生层按 `factor` 逐分量累加，最后写一条完整
  `values`；IR 允许重复，适配层再按 `(node, dof)` 求和后**只调一次**
  `setConstraint`。实测 0.01 + 0.005 − 0.002 = **0.013 m**（若逐条调用会被内核
  覆盖语义静默成 −0.002）；
- **与模型级 `Restraint.settlement` 同自由度**：`#applyRestraints` 先写沉降，
  `#applyPrescribedDisplacements` 后写工况值 → **工况值覆盖**（不是相加）。
  真机：模型级 0.005 m + 工况 0.01 m → 位移 0.01 m、轴力对应 0.01 m；
- **0 分量不覆盖**：IR 的 `values` 是整条自由度向量，但 0 在沉降 / 指定位移约定里
  是"该分量没有指定"（不是"约束到 0"）。适配层只对非零分量调用 `setConstraint`，
  否则同一结点上游模型级沉降的其它分量会被静默取消。派生累加后全零的结点不写
  条目；
- **非零弹簧冲突**：适配层在 `setConstraint` 之前给出可读错误（不是等内核
  `INVALID_MODEL`），IR 校验也已拦。

## 5. 支持的分析类型

| 类型 | 支持 | 说明 |
|---|---|---|
| `linear-static` | ✅ | 主路径；每个工况独立建模型后 `setConstraint` |
| `p-delta`（`nonlinear-static` + `solution: 'p-delta'`） | ✅ | 同为线性单元装配，同一位置施加；真机轴力 7.0e6 N 对拍通过 |
| 非线性静力（standard / displacement-control） | ❌ | 显式拒绝（λ 路径 / 无入口） |
| 弧长法 | ❌ | 显式拒绝（位移不是单一参考荷载的倍数） |
| 施工阶段 / 非线性续算链 | ❌ | `StagedFemModel` 只有零位移约束；建模前拒绝 |
| 模态 / 屈曲 / 时程 / 反应谱 | ❌ | 入口守卫在 preflight 之前拒绝 |

## 6. 真机数值对拍（`forced-displacement.integration.test.ts`）

轴杆：L=6 m、E=210 GPa、A=0.02 m²（b=0.2 × h=0.1）。

| 工况 | 期望 | 实测（相对误差 < 1e-9） |
|---|---|---|
| 两端轴向固定，一端强制 δ=0.01 m | N = EAδ/L = **7.0e6 N**；两端反力 ±7.0e6，和 0 | 通过 |
| 一端轴向自由，一端强制 δ=0.01 m | 刚体平动 δ；端力 0、反力 0 | 通过 |
| 两工况 δ=0.01 / 0.02 + linear-add | 轴力 7.0e6 / 1.4e7；组合 0.03 m、2.1e7 N | 通过 |
| 模型级沉降 0.005 + 工况 0.01 | 位移 0.01、轴力 7.0e6（不是 0.015 / 1.05e7） | 通过 |
| p-delta + 强制 δ=0.01 | 位移 0.01、轴力 7.0e6 | 通过 |
| 非零弹簧冲突 / 模态 / 时程 / 弧长 / 阶段 | 显式拒绝 | 通过 |

## 7. 测试数字

| 套件 | 本次 | 基线 | 新增 |
|---|---|---|---|
| `packages/*/src/*.test.ts` | **2745** | 2720 | +25 |
| `packages/*/test/*.test.js` | **262** | 262 | 0 |
| workbench client | **770** | 764 | +6 |
| demo web | **505** | 505 | 0 |
| `bio-struct-analysis` src | **825** | 816 | +9 |
| `bio-struct-model` src | **501** | 496 | +5 |
| `bio-plugin-norm-cn` | **156** | 156 | 0 |

`pnpm run build` / `pnpm run typecheck` 通过；`node scripts/i18n-coverage.mjs --check`
覆盖率 **62.8%**（gate 62.8%），退出码 0；`node scripts/check-joint-node-wording.mjs`
通过（新增 UI 文案统一写"节点"）。

## 8. UI

- 「荷载」页「节点荷载」组新增**第二个大按钮** `struct.load.apply.displacement`
  「强制节点位移」（order 25，与节点荷载同组，不新开组）；图标为端点 + 位移箭头；
- 对话框 `initialType: 'displacement'`、`lockType: true`，类型行只读；
- 目标复用 `load-target.js`：只列 frame；选中构件直接预填；选中派生节点按
  member id 最小、i 优先规范化；孤立节点 / 只有面的节点如实说"不能施加"；
- 六个分量输入：`ux/uy/uz`（m）、`rx/ry/rz`（rad），空 = 0，至少一个非零；
  行内错误标红、提交禁用；
- 荷载表类型列显示「强制节点位移」，分量显示第一个非零键，数值带 m / rad；
  中英 i18n 成对；锁定守卫 / 撤销重做 / document-changed 沿用通用链路；
- 真机：门式刚架左柱顶 `end=j, ux=0.01` → 文档条目形状
  `{"kind":"displacement","member":1,"end":"j","components":{"ux":0.01}}`；
  基线 maxDisp `1.074318e-3 m`、maxReaction `3.0e4 N`；
  施加后 maxDisp **1.0e-2 m**、maxReaction **2.097733e5 N**，
  位移最大差 `9.995027e-3 m`、反力最大差 `1.997927e5 N`；
  结果里存在 0.01 m 的分量；撤销/重做各 1 次请求；锁定后六条命令零请求；
  孤立节点给出"孤立节点不进分析 IR、不能施加"的提示且不预填目标；
  四边简支板选中面时提示"面 #1 不能施加强制节点位移"，下拉只含框架边梁（#17+）。

## 9. 遗留 / 边界

- **不支持任意结点**：文档层仍只锚在构件端点（与结点荷载一致），没有新增
  joint 实体；跨中 / 任意位置需先打断构件；
- **不做非 frame**：面 / 体块角点的转动自由度语义未统一，显式拒绝；
- **不做非线性 / 阶段**：`solveNonlinear` / `solveArcLength` 把位移与荷载一起
  放进 λ 路径，`StagedFemModel` 只有零位移约束；内核没有"按阶段指定位移"入口，
  适配层建模前显式拒绝；
- **0 不覆盖模型级沉降**：当前约定 0 = "该分量未指定"，因此无法用工况把某个
  模型级沉降分量"清零"；需要时请删除模型级沉降或改用荷载；
- **旋转约束 / 弹簧组合**：工况强制位移与同自由度非零弹簧仍显式拒绝；
  未来若内核支持"约束 + 弹簧"的罚函数表达，再放开；
- 演示服务里 `bio-plugin-cad` 的装配失败提示是既有环境问题（`fiber 未进入
  ACTIVE`），与本功能无关；控制台无 error。
