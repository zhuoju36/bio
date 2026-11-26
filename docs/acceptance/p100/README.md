# P100 验收：模态/动力分析的质量源定义 + 附加质量

分支 `feat-mass-source`，基线 `main@ee92e70`，本 worktree
`/home/zhuoju36/software-automation/bio-wt/mass-source`。

本期目标：**让模态 / 时程 / 反应谱的质量真正可配置**——在 femrs 质量矩阵里
生效，而不是只存 `spec.massSource` 却不读。

## 1. 契约

### 1.1 文档（v5，可选字段，旧文档逐位不变）

```ts
interface MassSourceDef {
  id: number
  name: string
  selfWeight?: boolean        // 缺省 true
  loadPatterns?: { pattern: string; factor?: number }[]
  addedMasses?: {
    target: { member: number; end: 'i' | 'j' }
    components: SixDof        // [mX,mY,mZ,rX,rY,rZ] kg / kg·m²
  }[]
}
ProjectDocument.massSources?: readonly MassSourceDef[]
```

- 模态 / 时程 / 反应谱的 `spec.massSourceName?: string` 引用命名源；
- legacy `spec.massSource: 'dead' | 'dead+live'` 保留：**两者都只取材料密度
  质量**，旧文档结果逐位不变（真机对拍见 §4.3）；
- 同时给 legacy 与命名源 → 校验 error `mass-source-conflict`；
- 都没有 → 材料密度质量（改造前行为）；
- 质量源名不得是保留字 `dead` / `dead+live`。

### 1.2 校验（`validateProjectDocument`）

- id / name 唯一、name 非空、非保留字；
- `selfWeight` 布尔；`loadPatterns[].pattern` 必须存在、`factor` 有限非负；
- 参与质量的样式**必须可转质量**：本期只接受 `NodalLoad`；
  线 / 面 / 温度 / 应变 / 强制位移 → error `mass-source-pattern-kind-unsupported`
  （可操作文案，提示改用附加质量）；
- `addedMasses`：构件存在、`end ∈ {i,j}`、6 个有限非负分量、至少一个非零；
- 静力 / 屈曲工况给 `massSourceName` → warning `masssource-not-applicable`。

单条定义的检查只有一份实现（`packages/bio-struct-analysis/src/mass-sources.ts`），
文档校验器与 store 写入口共用；返回问题清单、对缺字段 / `null` / `NaN` 不抛异常。

## 2. 荷载 → 质量换算规则与单位

本期**明确边界**：

| 输入 | 规则 | 单位 |
|---|---|---|
| 材料密度（`MaterialDef.density`） | `selfWeight !== false` 时由内核 lumped mass 计入；false 时该工况密度按 0 写入 | kg/m³ → kg |
| `NodalLoad` 样式 | `m = \|fz\| × factor / g`，加到该结点**三个平动分量**（每个分量都加同一个 m）；转动不加密 | fz: N；g = 9.80665 m/s²；m: kg |
| `LineLoad` / `SurfaceLoad` | 本期显式拒绝；**P105 已扩展为仅 `global-Z`**：线荷载 `\|q\|×长度/g` 两端各一半，面荷载 `\|q\|×面积/g` 角点均分。见 [`../p105/README.md`](../p105/README.md) | q: N/m 或 N/m²；m: kg |
| `addedMasses.components` | 直接写 6 分量 | 前 3: kg；后 3: kg·m² |

同一结点 / 分量多条来源（样式、附加质量、重复引用）**求和**，不覆盖。
`factor` 乘到转出的质量上。

## 3. 派生 / IR / 适配层映射

IR（`AnalysisCaseBase`）：

```ts
interface CaseMassSource {
  selfWeight: boolean
  nodalMasses: { node: number; values: number[] }[]  // 6 分量、按结点升序、已求和
}
```

派生（`derive.ts`）：

1. 读工况 `spec.massSourceName`，解析命名源；不存在 / 混用 legacy → 显式失败；
2. `addedMasses.target` 用 `resolveAnchor` 落到派生结点（与 `NodalLoad` 同一套
   锚定：同坐标按 member id 最小、`i` 优先）；
3. 样式里的每条 `NodalLoad` 解析到结点，按 `|fz|·factor/g` 累加；
4. 输出按结点排序的 `nodalMasses`；
5. 只对 modal / time-history / response-spectrum 生效；其它类型不写 IR。

适配层（`FemrsSolver`）：

1. 模态 / 时程 / 反应谱构建 `FemModel` 时传入本工况 `massSource`；
2. `selfWeight === false` → `#buildGeometry` 把**本工况**单元密度置 0
   （按工况重建模型，不改共享 IR）；
3. `#applyNodalMasses` 对每个结点 / 分量调用内核
   `addNodalMass(node, comp, mass)`（`comp` 为每结点自由度序号；6 自由度时
   0..5，3 自由度时只允许 0..2）；
4. `#assertMass` 相应调整：`selfWeight=false` 时不再要求每个单元有 density，
   但要求至少有非零附加质量；
5. 静力 / 屈曲不读 `massSource`，静力结果不变。

## 4. 数值对拍（真实 femrs WASM）

单自由度轴向模型：`E=3e10 Pa, b=0.3, h=0.6, L=6 m, ρ=2500 kg/m³`；
根端固定、端部只放开 UX。闭式解 `f = √(k/m)/(2π)`，`k=EA/L`，
结构等效质量 `m₀ = ρAL/2`。

| 工况 | 计算频率 | 期望 | 误差 |
|---|---|---|---|
| 仅材料密度 | 129.9494668723 Hz | `√(k/m₀)/(2π)` = 129.9494668723 Hz | < 1e-9 |
| `selfWeight=true` + 附加质量 `m₀` | 91.8881492370 Hz | `f₀/√2` = 91.8881492370 Hz | < 1e-9 |
| `selfWeight=false` + 只给节点质量 `m₀`（材料无 density） | 129.9494668723 Hz | 解析 129.9494668723 Hz | < 1e-9 |
| 文档 `NodalLoad` 样式（fz = −g·m₀）经派生转质量 | 91.8881492370 Hz | `f₀/√2` = 91.8881492370 Hz | < 1e-8 |

时程 / 反应谱：`selfWeight=false` + 节点质量、材料无 density 也能求解，
位移 / 响应均为有限非零数（缺质量时内核会给出 NaN/Inf）。

真机（5146）门式刚架：

| 工况 | 一阶频率 |
|---|---|
| 模态-默认（材料密度） | 5.776943534 Hz |
| 模态-质量源（恒载样式 fz=−60 kN + 附加 3×20000 kg，`selfWeight=true`） | 1.956936470 Hz |
| 模态-legacy（`massSource:'dead+live'`） | 5.776943534 Hz（与默认逐位相同） |

模态结果里的总质量与参与比也随质量源变化：

| 工况 | 总质量（X/Y/Z，kg） | 累计参与比（X/Y/Z） |
|---|---|---|
| 模态-默认 | 4300 / 4300 / 4300 | 0.9999994 / 1.0 / 0.34797 |
| 模态-质量源 | 30418.3 / 30418.3 / 30418.3 | 0.9999965 / 1.0 / 0.95278 |

总质量增加 = 恒载样式 fz 转质量（60000/9.80665 ≈ 6118.3 kg）+ 附加质量
3×20000 kg 平动 + …；Z 向参与比从 0.348 提到 0.953（质量分布改变）。

## 5. 真机验收（Playwright + demo server 5146）

服务端：`PORT=5146 BIO_DATA_DIR=/tmp/p100-data BIO_WORKSPACE_DIR=/tmp/p100-workspaces FEMRS_MODULE=<femrs pkg>/femrs.js node examples/bio-demo-web/server.ts`
（5149/5148/5147/5199 已被其它进程占用，按任务"不抢 5150–5186"的约束改用 5146。）

步骤与结果：

1. `GET /api/state?workspace=portal-frame` → `POST /api/struct/open`
   打开门式刚架 fixture；
2. **定义页**质量源对话框截图 → 通过 UI 新建「UI 质量源」：
   `selfWeight=false` + 恒载样式 + 构件 #1 j 端附加 3×5000 kg；
   模型树出现「质量源」组（2 条）；
3. 工况对话框打开「模态-质量源」，质量源下拉显示「恒载+设备」，
   底部提示说明 legacy 语义；
4. 右键选中「模态-质量源」→「运行选中工况」→ 结果区一阶频率
   **1.9569 Hz**（顶部标签「第 1 阶 · 1.957 Hz」）；
5. 删除被引用的「恒载+设备」→ 400
   `mass-source-in-use`，点名工况「模态-质量源」；
6. 删除未被引用的「UI 质量源」→ 200；`/api/struct/undo` 恢复；
   `/api/struct/redo` 再删；再 undo 恢复；
7. `POST /api/struct/lock {locked:true}` 后删除质量源 → 409 `model-locked`；
   解锁后恢复可编辑；
8. legacy 工况（`massSource:'dead+live'`）求解频率与默认逐位相同。

截图：

- `docs/acceptance/p100/p100-01-mass-source-dialog.png` — 质量源对话框（列表 + 自重 + 样式 + 6 分量附加质量）
- `docs/acceptance/p100/p100-02-model-tree-mass.png` — 模型树「质量源」组
- `docs/acceptance/p100/p100-03-modal-case.png` — 模态工况的质量源下拉 + legacy 提示
- `docs/acceptance/p100/p100-04-frequencies.png` — 选中质量源工况的一阶频率 1.957 Hz

## 6. 测试与检查

| 项 | 结果 |
|---|---|
| `pnpm build` / `tsc -b` | 通过 |
| `pnpm typecheck` | 通过 |
| `pnpm test` | 通过 |
| `check:styles` | 新增违规 **0**（新对话框用 `setAttribute('style')` 写法，沿用 time-function-dialog 的约定） |
| i18n 覆盖率 | 66.5%（阈值 65.9%） |
| src 测试 | 2897（基线 2868） |
| packages/*/test | 289（基线 289） |
| workbench client | 832（基线 822） |
| demo src | 588（基线 582） |
| analysis | 854（基线 837） |
| model | 529（基线 515） |
| norm-cn | 156（基线 156） |

新增测试：

- `packages/bio-struct-analysis/src/validate-document.test.ts`：质量源定义 /
  样式可转质量 / 附加质量 / 引用 / legacy 互斥 / 畸形输入；
- `packages/bio-struct-model/src/derive-mass-source.test.ts`：结点映射、
  同结点求和、`fz/g` 换算、legacy 不产 IR、错误分支、改名同步、CRUD 撤销；
- `packages/bio-struct-solver-femrs/src/mass-source.integration.test.ts`：
  真实内核的 1/√2 对拍、`selfWeight=false`、NodalLoad 派生转质量、
  时程 / 反应谱路径；`solver.test.ts` 另加替身断言（密度清零 + 6 分量
  `addNodalMass` 调用）；
- `packages/bio-plugin-struct-workbench/client/test/mass-source-dialog.test.js`：
  对话框纯函数 / 校验 / 模型树分组 / 工况下拉；
- `examples/bio-demo-web/src/definitions.test.ts` 与
  `definitions-bridge.test.ts`：HTTP 端点 CRUD、删除保护、撤销、bridge 传输；
- 既有 case-dialog / model-tree / definitions-tree / i18n 测试按新行为更新
  （质量源下拉由「legacy dead / dead+live」改为「默认 + 命名源 + 旧文档 legacy」）。

## 7. 遗留 / 边界

> P105（`feat-mass-followup`）已把线 / 面 `global-Z` 荷载转质量与转动质量数值对拍
> 补齐，见 [`../p105/README.md`](../p105/README.md)。本节保留 P100 当时的边界，
> 作为演进记录。

- **线荷载 / 面荷载转质量**：P100 显式拒绝；P105 已按 SAP2000 风格的
  "竖向合力 / g"实现（线两端各一半、面角点均分，均为简化规则）。
- **转动附加质量**：femrs `addNodalMass` 的 `comp` 在 6 自由度模型里支持
  3..5；P105 已用真实内核数值对拍（`rX×4 → 扭转频率÷2`），并确认材料密度
  lumped mass 不含转动惯量。
- **风 / 地震质量源联动**：反应谱 / 时程只按自身 `spec.massSourceName` 装配
  质量矩阵；没有"自动取抗震质量源"的规范规则（属于规范插件）。
- **legacy `dead+live`**：语义固定为材料密度质量，不会把活载样式转质量；
  新文档请使用命名质量源。
- 不做"从楼板导荷自动转质量"的完整 SAP 规则（精确 tributary 仍未实现）。
- 未改 femrs Rust（复用现有 `add_nodal_mass`）、CAD / AI / 设计系统 / 支座符号。
