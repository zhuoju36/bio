# P321 工程正确性修复：求解器插件入口 / 钢设计缓存 / 抗震宽厚比 / 组合语义 / 矩形 J

> 分支 `fix-p321`，基线 `main@e812d8e1`。范围来自审查报告的 P0/P1 工程正确性项：
> `FemrsSolverPlugin` 入口转发、`SteelDesignService` 结果缓存、抗震宽厚比非正限值、
> 非线性组合的线荷载还原、矩形截面扭转常数对称性。**不 push / 不 merge**。

## 0. 结论

1. **求解器插件**补上 `solveCase` / `solveChain` 委托（此前只有 `solve` /
   `solveStaged`）。真实 cordis 装配 + 真实 femrs 下，单工况与续算链都能走通；
   单工况入口仍拒绝带 `continuesFrom` 的工况（绝不从零算）。
2. **钢设计缓存**从"只绑分析 `inputHash`"改为"`inputHash` + 设计输入指纹
   （sidecar 三层参数 + 文档牌号/截面/构件）"。修改 K/L/β/D-C/抗震等级、设计组、
   构件覆盖、文档牌号或截面后，`result()` 立即返回 `null`（`resultStale=true`），
   不再返回旧 D/C。牌号名不进分析 IR（E 相同），因此这条必须由设计指纹兜住。
3. **抗震宽厚比**：翼缘 / 腹板分别判定；腹板限值 `(β − η·ρ)·εk ≤ 0` 时
   直接 **fail**（不再因为"翼缘 D/C 更大"而选翼缘放行），承载力 ≤ 0 不再 `skipped`。
   箱形梁的腹板公式同样处理。
4. **组合线荷载**：只有 `linear-add` 才线性累加；`envelope` / `absolute-add` /
   `srss` 没有与"逐分量组合后的端力"自洽的单一跨间线荷载场，显式返回 `failure`，
   设计站跳过该组合并给原因，不再拼假平衡曲线。
5. **矩形扭转常数**：改为与截面 registry 同一份 `rectTorsionConstant`
   （`J = a·b³/3·(1 − 0.63·b/a)`，`a=max(b,h)`、`b=min(b,h)`），对 b/h 互换严格对称。
   300×600 矩形从旧值 `0.014839` 修正为 Saint-Venant 近似的 `0.003699 m⁴`
   （旧值把长边当成了立方项，约为正确值的 4 倍；0.229 只是长宽比 2 时的级数首项系数，
   不是通用常数）。
6. **测试**：全仓 `pnpm test` 通过（TS 单元 4577 pass / 23 skip；包级 330；
   client 774 + 2478；demo-web 1567 pass / 14 skip；0 fail）；
   `pnpm run build`、`pnpm run typecheck` 退出码 0；`check:ai-tools` / `check:brand` 通过。
7. **P321 真机验收**：`p321-acceptance.mjs` **36 / 36 PASS**（真实 femrs WASM，
   日志 `p321-verify-log.txt`）；插件入口真机测试 5/5。
8. **回归**：p235 **73/73 PASS**。p296 在 M1 超时：其脚本仍等待
   `.bio-steel-dialog`，而 P318 起钢设计对话框已迁到 `.bio-steel-dialog-shell`
   （P318 提交 `fafdd71c`，p296 脚本最后一次修改在 P308 `67773675`）——这是
   **基线既有**的脚本失配，不是本轮改动引入；本轮未改该旧脚本（见 §4）。

## 1. 修复与公式依据

### 1.1 求解器插件转发（`bio-struct-solver-femrs/src/plugin.ts`）

注册进 `ctx.structSolvers` 的是插件实例，编排层（`runAnalysis`）只认实例上声明的
方法。补：

```ts
solveCase(model, caseName, options)  → this.solver.solveCase(...)
solveChain(input, options)           → this.solver.solveChain(...)
```

适配层里的入口守卫（工况不存在、未实现类型、单工况带 `continuesFrom`、时程能力边界、
预检）全部保留，插件不复制第二套判定。真机测试
`bio-plugin-struct-workbench/src/femrs-plugin-solve.integration.test.ts` 覆盖：
单工况悬臂挠度/反力、`A→B` 续算链与一次性 `C(100%)` 位移逐位一致、
单工况拒绝续算、缺失工况的可操作错误。

### 1.2 钢设计缓存（`bio-plugin-steel-design/src/service.ts`）

缓存键：

```text
documentGuid + analysis.inputHash + SHA-256(canonicalizeIr({
  preferences, groups, memberOverrides,
  materials, frameSections, members,
}))
```

为什么不能只绑 `inputHash`：

- sidecar 的 K/L/β/D-C/抗震等级/分组完全不进分析 IR；
- 文档牌号 `material.name` 只影响设计强度，Q355→Q235 的 E 相同，分析 `inputHash`
  可能不变（验收脚本专门构造了这一情形并断言哈希不变、结果仍过期）；
- 截面/构件定义虽多数进 IR，但显式纳入指纹可避免"设计读文档、缓存只认 IR"的
  口径裂缝。

指纹只含设计输入，不含 `updatedAt`：保存同一组参数不会误判过期（有测试钉住）。
`result()` / `snapshot()` / `run()` 共用同一个指纹函数。

### 1.3 抗震宽厚比（`bio-plugin-steel-design/src/checks.ts`）

依据 GB 50011-2010 表 8.3.2 / JGJ 99-2015 表 7.4.1：

- H 梁腹板限值：`(β − η·ρ)·εk`（一级 72−120ρ、二级 72−100ρ、三级 80−110ρ、
  四级 85−120ρ；`ρ = max(0, −N/(A·f))`）。
- H 梁翼缘限值：一级/二级 9、三级 10、四级 11（乘 εk）。
- H 柱翼缘 10/11/12/13、腹板 43/45/48/52（乘 εk）；箱形柱壁板 33/36/38/40；
  圆管径厚比 50/55/60/70；箱形梁翼缘 30/30/32/36（乘 εk）。

当 `ρ` 足够大时腹板限值会降到 0 或负数。旧实现先算 `web / webLimit`（负数），
再与正的 `flange / flangeLimit` 比大小，结果总是选翼缘，于是"腹板必然不满足"被
静默放行。现在的处理：

1. 翼缘、腹板分别算 D/C（限值 ≤ 0 的 D/C 记为 `Number.MAX_VALUE`，有限大数，
   避免 Infinity 经 JSON 变 null）；
2. 任一部分超限即 fail，控制项取 D/C 较大者；
3. 结果 `inputs` 同时保留 `flangeDc`、`webDc`、`flangeOver`、`webOver`；
4. 承载力 ≤ 0 时 `status='fail'`（`capacityNonPositive: 'fail'`），`dc` 为
   `Number.MAX_VALUE`，原因点名轴压比超出公式适用范围，**不是 skipped**。

### 1.4 组合线荷载（`bio-plugin-steel-design/src/stations.ts`、`design.ts`）

`combinationLineLoads` 只对 `linear-add` 求和。`envelope` / `absolute-add` /
`srss` 返回 `failure`：

- `envelope`：分析结果逐分量取"绝对值最大的单支"（`result-combination.ts` 明示不是
  完整 ± 包络），端力各分量可能来自不同工况；
- `absolute-add`：逐分量 `Σ|fᵢ·Rᵢ|`，线荷载按系数直接相加不再对应这份端力；
- `srss`：频域量组合，不能落到静力端力/线荷载。

设计站遇到 `failure` 显式跳过该组合，并把原因写进 `skippedMembers`（全部组合都
不可用时以"全部被跳过"抛出可操作错误）。验收里真实门式刚架的 `ENV`（envelope）
组合被拒绝，`C1`/`C2`（linear-add）仍正常出结果。

### 1.5 矩形扭转常数（`bio-struct-model/src/section.ts`、`bio-struct-analysis/src/section-shapes.ts`）

```text
J = rectTorsionConstant(b, h)
  = a·b³/3 · (1 − 0.63·b/a),  a = max(b,h), b = min(b,h)
```

这是 Saint-Venant 矩形扭转的常用近似（`a` 为长边、`b` 为短边；不含圆角、不计
翘曲约束）。`bio-struct-analysis` 的截面 registry 早已用这份公式（300×600 →
`0.003699 m⁴`），本轮把 `rectanglePrincipalMoments` 改为 import 同一个函数，
**只有一份实现**。旧公式 `0.229·b·h³`：

- 对 300×600 把长边放进立方项，得到 `0.014839`，约 4 倍偏大；
- b/h 互换后结果不同（J 不是方向相关的量，必须对称）。

## 2. 真机验收（P321）

```bash
pnpm run build
node docs/acceptance/p321/p321-acceptance.mjs
```

日志 `docs/acceptance/p321/p321-verify-log.txt`：**36 / 36 PASS**。覆盖：

| 段 | 内容 |
|---|---|
| 结构求解 | 3 构件 → 3 个 frame3d 单元；D/L finished；C1/C2/ENV 有结果；C1 ΣRz=114 kN、C2 ΣRz=90 kN（真实内核平衡）；inputHash / provenance |
| 钢设计结果 | 3 根构件全部完成；结果绑定 inputHash；`result()`/`resultStale`；ENV 被拒绝；C1 有有限 D/C；报告含 GB 50017-2017 |
| 缓存过期 | K / L / β / D-C / 抗震等级 / 设计组 / 构件覆盖 / 文档牌号（inputHash 不变）/ 文档截面，逐项 `result()=null` + `resultStale=true`；相同参数保存不误判 |
| 公式回归 | linear-add 线荷载累加；envelope 显式 failure；J 对 b/h 对称且 = 3.699e-3 |

另有真实 cordis + femrs 的插件入口测试
`packages/bio-plugin-struct-workbench/src/femrs-plugin-solve.integration.test.ts`
**5 / 5 PASS**（单工况、续算链、入口守卫）。

## 3. 单测 / 回归

| 项 | 结果 |
|---|---|
| `pnpm run build` | 0 |
| `pnpm run typecheck` | 0（含 check:brand / joint-node / tsconfig / design-tokens） |
| `pnpm test` | 0；TS 4577 pass / 23 skip，包级 330，client 774 + 2478，demo-web 1567 pass / 14 skip |
| 钢设计包单测 | 71 pass（含新增 10 条抗震宽厚比、5 条组合语义、5 条缓存、1 条 envelope 设计站） |
| 结构模型 / 分析截面 | 63 pass（含 J 对称与 3.699e-3） |
| femrs 求解器真机 | 468 pass（含插件插件入口 5 条在 workbench 包） |
| p235 真机 | **73 / 73 PASS** |
| p296 真机 | **未通过（基线既有）**：M1 等待 `.bio-steel-dialog` 超时；P318 起对话框根类名为 `.bio-steel-dialog-shell`，p296 脚本自 P308 后未更新。与本轮后端改动无关；本轮未改旧验收脚本。 |

## 4. 限制与未做

- `envelope` / `absolute-add` 组合**不做**近似包络：它们需要按工况逐支（min/max）
  重新采样，而当前 `CaseResult` 的 envelope 只有单支；选择显式拒绝并把原因交给
  用户（改用 `linear-add` 或对分项组合分别设计）。这是保守且可复核的取舍。
- 抗震宽厚比限值 ≤ 0 表示**轴压比超出公式适用范围**，不是"规范允许无限宽厚比"；
  本实现判 fail 并给出 `ρ`/限值，不自动反算允许轴压比。
- 矩形 J 仍是**近似**（无圆角、无翘曲约束）；需要精确值时应直接给
  `properties.J`（适配层原样使用）。
- 缓存指纹含 `document.members`，超大模型每次 `result()`/`snapshot()` 会多一次
  规范化哈希；这是"设计输入变化必须过期"的代价，未做增量缓存。
- p296 旧验收脚本未适配 P318 的 DialogShell（见 §3），本轮不修改它。

## 5. 提交

- `fix(solver)：FemrsSolverPlugin 补 solveCase/solveChain 委托（P321）`
- `fix(steel)：结果缓存纳入设计输入指纹，参数/牌号/截面变化即过期（P321）`
- `fix(steel)：抗震宽厚比非正限值判 fail、翼缘腹板独立判定、非线性组合显式拒绝（P321）`
- `fix(struct)：矩形扭转常数按 Saint-Venant 长边公式并保证 b/h 对称（P321）`
