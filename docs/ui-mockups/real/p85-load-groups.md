# P85 荷载页分组 + 温度 / 应变荷载

分支 `feat-load-groups`，基线 `main@c9b6ab4`，端口 **5158**。
验收脚本 `p85-acceptance.mjs` 自起演示服务（`BIO_DATA_DIR=/tmp/p85-data`、
`BIO_WORKSPACE_DIR=/tmp/p85-workspace`），本次运行 **70 / 70 PASS**，
控制台 0 error、0 pageerror。

截图：`p85-01-load-groups.png`（荷载页三个组 + 五个按钮）、
`p85-02-temperature.png`（温度荷载对话框，已填 +20 K / α=1.2e-5）、
`p85-03-strain.png`（应变荷载对话框，已填 ε0=-5e-4）、
`p85-04-results.png`（施加温度 + 应变后求解：工况已完成、位移/反力结果）。
日志：`p85-verify-log.txt`。

## 1. 三个组与命令契约

荷载页（`tab: 'load'`）按**组内最小 order** 排序（ribbon 的 `orderedGroups`），
不能三组都写 20——那样会退化成按组 id 字母序。

| 组 | 组名 | order（组内按钮） | 按钮 |
|---|---|---|---|
| `nodal` | 节点荷载 | 20 | `struct.load.apply.nodal`（大） |
| `frame` | 框架荷载 | 30 / 31 / 32 | `struct.load.apply.frame`（大）、`struct.load.apply.temperature`（小）、`struct.load.apply.strain`（小） |
| `surface` | 面荷载 | 40 | `struct.load.apply.surface`（大） |
| `unload` | 卸载 | 50 | `struct.load.remove`（独立组） |

- 五个施加命令都在 `createApplyLoadCommands` 里用同一个对话框：
  `initialType` 写死 + `lockType: true`，类型行只读展示，不出现类型单选；
- 数据源缺 `saveLoad` / `savePattern` 时五条命令都 `enabled() === false`，
  `disabledReason()` 指明缺哪个端点（不给假按钮）；
- `struct.load.remove` 放独立「卸载」组：它删**任意类型**的已选荷载，归进
  节点 / 框架 / 面任何一组都会暗示"只删这一种"；
- 旧的 `group: 'apply'`（组名「施加」）与旧单一入口 `struct.load.apply`
  已删除；真机断言 DOM 里不存在这两个组 / 命令。

目标预填沿用 `load-target.js`：框架荷载 / 温度 / 应变只列 `frame`；
面荷载只列 `surface`；节点荷载仍按派生节点 / 支座端点规范化到
`member + end`（同坐标按 member id 最小）。选中面时点温度 / 应变 / 框架，
下拉里没有面、预选第一根框架、提示「当前选中的是面 #1，不能施加温度荷载…」，
取消后零保存请求（真机覆盖三种）。

## 2. 温度荷载（UI → 文档 → 求解）

对话框字段（`kind: 'temperature'`）：

| 字段 | 单位 | 规则 |
|---|---|---|
| `dtUniform` | K | 必填有限数、可负（降温）；与梯度不能同时为 0 |
| `dtGradient` | K | 缺省 0；方向 = frame 单元局部 **+z**（`T(+z) − T(−z)`） |
| `alpha` | 1/K | 可留空 = 取构件材料 `alphaT`；非空必须是正的有限数 |

提交 `POST /api/struct/loads`（`action: 'add'`），写入选中样式；
`dtGradient === 0` 不写键、`alpha` 留空不写键。服务端仍走
`StructModelStore.addLoad` 的入口守卫（非有限 / 两者为 0 拒绝），
因此 UI 与服务端同一套判定。

派生 / 求解沿用既有链路：`TemperatureLoad` → `LoadCase.temperatureLoads`
（工况 factor 乘到 `dtUniform/dtGradient`）→ 适配层 `setElementTemperature`
（frame 梯度另外 `setFrameSectionDepth`）。本次只补 UI，没有改内核。

真机数字（门式刚架，梁 B1 `member=2`，恒载样式）：

| 状态 | 最大位移 | 梁 B1 轴力 |
|---|---|---|
| 基线（无温度 / 应变） | `1.074318e-3 m` | `−8.951463e3 N` |
| 加温度（+20 K，α=1.2e-5） | `9.669007e-4 m` | `−1.145787e4 N` |
| 再加应变（ε0=−5e-4） | `1.190687e-3 m` | `−6.236186e3 N` |

位移向量最大分量差：温度 vs 基线 `3.6e-4 m`，应变 vs 温度 `7.5e-4 m`；
两次都真实改变位移场与梁轴力，不是只改显示。文档条目 / 荷载表 / Ctrl+Z /
Ctrl+Y 各验证一次（每次撤销 / 重做只发 1 个请求）。

## 3. 应变荷载（文档 / IR / 派生 / 适配 / UI）

### 文档层

```ts
interface StrainLoad {
  readonly kind: 'strain'
  readonly member: number   // 只 frame；负值允许
  readonly eps0: number     // 均匀初始（无应力）应变，无量纲
}
```

符号与内核一致：`ε0 < 0` = 预张（受约束时轴力 `N > 0`），`ε0 > 0` = 预压；
两端固定、`u = 0` 时 `N = −E·A·ε0`。`eps0 = 0` 视为"存在但不产生作用"，
文档校验 / store 入口都显式拒绝。工况 factor 会乘到 `eps0`。

### IR

```ts
interface ElementInitialStrain { element: number; eps0: number }
interface LoadCase { initialStrainLoads?: readonly ElementInitialStrain[] }
```

与 `temperatureLoads` **并列**：两者都是约束应变、不是外力；内核把两者的一致
节点荷载相加（`ε_eff = α·Δt + ε0`），所以字段互不覆盖，同一单元可同时有
温度与应变。`hashAnalysisModel` 用整模型规范化序列化，新字段自动进哈希
（测试断言 `initialStrainLoads` / `eps0` 变化都会改变哈希）。

### 派生

`derive.ts` 的 `appendStrainLoad`：只接受派生为**线性 `frame3d`** 的单元；
共旋梁柱 / 集中塑性铰 / 壳 / Link / 桁架显式失败（`strain-element-unsupported`）；
同一工况同一单元两条 → `strain-load-duplicate`（内核
`setElementInitialStrain` 是覆盖语义）。**重复规则与温度一致**：文档层只判
单条可解释性（因为不同样式 / 工况可以各有一条），派生按展开后的单元判重并
拒绝覆盖；要叠加请先在文档里合并成一条（ε0 相加）。

### 适配

`FemrsSolver.#applyInitialStrains` 在几何建好后调用
`setElementInitialStrain(id, eps0)`（与温度同一位置）。旧内核产物没有该入口
→ `initial-strain-kernel-missing` 显式失败；非 `frame3d` → 显式失败；
不静默按"没有应变"算。线性续算链按单元累加 `eps0`；施工阶段与非线性续算链
显式拒绝（`StagedFemModel` 没有初应变入口、非线性链是共旋 / 塑性铰单元）。

真机解析对拍（`femrs.integration.test.ts`）：
- 两端固定、`ε0 = −5e-4`、`E=210 GPa`、`A=0.08 m²` → `N = −EAε0`
  （`1e-9` 相对容差），两端反力 `∓N`；
- 一端自由 → 自由端位移 `ε0·L`、端力恒 0（无应力应变，不是外力；
  绝对容差 `1e-8 N` 吸收内核 `~1e-9 N` 量级浮点残差）；
- 文档（预应力样式 + 工况）→ 派生 → 求解全链路同样对拍 `N = −EAε0`。

## 4. 测试数字

- `pnpm test`：**全部通过**（基线 src 2692 / test 262 / workbench 756 /
  demo 505 / analysis 804 / model 489 / norm-cn 156 不放宽）。
  本次实测：src 2720、test 262、workbench 764、demo 505；
  单包 analysis 816（+12）、model 496（+7）、norm-cn 156（不变）。
- 新增 / 修改的测试：
  - `bio-struct-analysis`：`validate.test.ts` 新增 7 条 IR 初始应变用例
    （合法 / 重复 / 非 frame / 非有限 / 0 / 分析类型 / 与温度共存 / 畸形输入），
    `validate-document.test.ts` 新增 4 条文档用例，`hash.test.ts` 新增 1 条；
  - `bio-struct-model`：`store.test.ts` 新增入口守卫与合法写入 / 撤销，
    `derive.test.ts` 新增 6 条（IR 形状 / factor / 重复 / 与温度共存 /
    非线性拒绝 / 非 frame 拒绝）；
  - `bio-struct-solver-femrs`：`solver.test.ts` 新增 4 条接线用例，
    `femrs.integration.test.ts` 新增 3 条真机解析对拍；
  - `bio-plugin-struct-workbench`：`loads.test.ts` 新增温度 / 应变 API 与
    字段定位用例；客户端 `load-editor-dialog.test.js` 新增 4 条纯函数 +
    3 条对话框用例，`load-commands.test.js` / `load-target.test.js` 按三组契约更新。
- `pnpm run build` 通过；`pnpm run typecheck` 通过；
  `node scripts/check-joint-node-wording.mjs` 通过（124 个 UI 源文件、71 处白名单）；
  `node scripts/i18n-coverage.mjs --check`：**62.8%**（1727/2750）≥ 62.8%。

## 5. 遗留 / 明确不做

1. **强制节点位移**：本次不做。当前内核只支持模型级支座 settlement，不能按
   工况作为荷载；要按工况需要改 IR / 求解器语义，单独决策。
2. **壳的温度入口**：派生层已支持线性 `shell4` 温度，但本表单仍只对
   `frame` 开放（任务要求当前只 frame）；壳温度 UI 可在后续加一个"目标类型"
   开关时一起做。
3. **施工阶段 / 非线性链的应变**：显式拒绝，不静默忽略。阶段建模器没有
   初应变入口；非线性链的梁柱是共旋 / 塑性铰单元，内核
   `setElementInitialStrain` 报 `NOT_IMPLEMENTED`。
4. **同一单元重复应变**：显式拒绝（覆盖语义），不自动相加；要叠加请在文档里
   合并成一条（ε0 相加）。
5. **alpha 留空**：依赖材料 `alphaT`。演示算例 C30 没有 `alphaT`，真机验收
   显式填 `1.2e-5`；"留空 = 取材料 alphaT"由求解器集成测试与客户端纯函数
   测试覆盖，未在演示算例里伪造材料值。
