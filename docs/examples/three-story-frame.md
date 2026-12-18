# 三层框架示例（平台工况能力演示）

> 模型：3 层 × 2×2 跨规则框架，柱 500×500、梁 300×600、C30、楼板 120mm。
> 目的：把平台**当前已实现**的工况类型放进可以真的求解、可以切换查看的演示工程，
> 并如实说明三类分析能力为什么必须拆成三份文档。

## 1. 先看结论：为什么是三个工作区

平台的一份文档只有**一张派生单元表**（派生是纯函数 `doc → IR`，单元类型由文档里
声明的分析类型决定）。因此下面三条约束决定了一个"全都有"的模型不存在：

1. **施工阶段与其它分析主体互斥**。`validate-document.ts` 的
   `stage-analysis-type-unsupported` 明确拒绝 staged-construction 与
   nonlinear-static / modal / buckling / time-history / response-spectrum 同文档，
   因为施工阶段是"整份文档只做阶段分析"的分析主体（没有"先施工再模态"这种可解释
   的结果归属，ADR-0022 / ADR-0024）。
2. **非线性会换掉整张单元表**。文档里只要有一条 nonlinear-static 工况，框架 / 面就
   派生共旋单元（`frame3d-corotational` / `shell4-corotational`）；同一份 IR 里的
   线性静力 / 模态 / 时程工况会被求解器**显式拒绝**（"共旋单元但本次分析不是
   nonlinear-static"）。所以非线性只能单独成文档。
3. **壳的阶段化只支持第 1 阶段**（`stage-shell-member`）。真实 120mm 壳板放进
   3 阶段计划时，2F/3F 楼板必须在第 1 阶段激活、而它们的柱还没施工 → 阶段子模型里
   的上层楼板无约束（机构）。所以三阶段样本改用**只导荷虚面**
   （`surface.behavior = 'none'`，平台的既有能力，不需要新求解能力）。

这不是缺陷，而是当前"一份文档一个分析主体"的有意裁决。示例按分析能力拆成三个
工作区，每个都能在自己的文档里**真的算**：

| 工作区 | 样本文件 | 覆盖工况类型 |
|---|---|---|
| 三层框架示例 | `examples/bio-demo-web/examples/three-story-frame.project.json` | linear-static、modal、response-spectrum、buckling、time-history |
| 三层框架示例（几何非线性） | `examples/bio-demo-web/examples/three-story-frame-nonlinear.project.json` | nonlinear-static |
| 三层框架示例（三阶段施工） | `examples/bio-demo-web/examples/three-story-frame-staged.project.json` | linear-static、staged-construction |

三份文档共享同一套几何 / 截面 / 材料 / 编组参数，但独立建模。

## 2. 模型参数

| 项 | 值 |
|---|---|
| 平面 | X 向 2 跨 × 6 m、Y 向 2 跨 × 6 m（12 m × 12 m） |
| 层数 / 层高 | 3 层 × 3.6 m，总高 10.8 m |
| 柱 | 500 mm × 500 mm 矩形，C30 |
| 梁 | 300 mm × 600 mm 矩形，C30 |
| 材料 | C30：E = 30 GPa、ν = 0.2、ρ = 2500 kg/m³、α = 1.0e-5 /K |
| 楼板 | 120 mm 四角面（主样本 / 非线性样本派生 `shell4`；三阶段样本用只导荷虚面） |
| 支座 | 首层 9 根柱脚固定（6 向） |
| 结点 / 构件 | 36 结点；主样本 75 构件 = 27 柱 + 36 梁 + 12 板；三阶段样本 75 = 27 柱 + 36 梁 + 12 虚面 |
| 编组 | 每层一个显式编组 `1F` / `2F` / `3F`（柱 + 该层梁；三阶段样本用它做 `activateGroups`） |

构件由 `generateFrame` 生成（规则框架的唯一真相源），编组 / 荷载 / 工况 / 组合通过
store API 追加；脚本按几何（不是 id 顺序）查构件，避免 id 随 `nextId` 漂移。

### 荷载与假定

| 样式 | 种类 | 内容 | 假定 / 说明 |
|---|---|---|---|
| 恒载 | dead | 楼面 5.0 kN/m²（向下）+ 自重系数 1 | 自重由材料密度自动算，不由生成器写死 |
| 活载 | live | 楼面 2.0 kN/m² | 演示量级 |
| 风X / 风Y | wind | 每层 36 kN，均分到该层 9 个结点（每结点 4 kN） | 假定迎风面 12 m × 3.6 m、等效风压约 0.83 kN/m²（含体型系数），只用于演示量级，不是规范风荷载 |
| 温度 | temperature | 全部梁柱均匀升温 20 K | α 取材料 `alphaT`；不设温度梯度 |
| 屈曲参考荷载 | dead | 楼面 5.0 kN/m²（向下），自重系数 0 | 见 §5 第 1 条：内核屈曲入口没有重力项 |
| 恒活折算（非线性样本） | dead | 楼面 7.0 kN/m²（= 5 + 2），自重系数 0 | 见 §5 第 2 条：内核非线性入口没有重力项 |
| 施工恒载-1F/2F/3F | dead | 该层楼面 5.0 kN/m²，自重系数 1 | 每个阶段只装自己的荷载，否则第 1 阶段会把荷载加到尚未施工的梁上 |

风荷载是**结点力**（锚在该层下方柱的 j 端），不是侧向线荷载；这是平台当前
`NodalLoad` 的直接用法，避免把风压折算成梁上分布荷载时引入额外的方向假定。

## 3. 工况清单

### 3.1 三层框架示例（主样本）

| # | 工况 | 类型 | 参数 | 说明 |
|---|---|---|---|---|
| 1 | 恒载 | linear-static | 引用「恒载」×1.0 | 自重系数 1 + 楼面 5 kN/m² |
| 2 | 活载 | linear-static | 引用「活载」×1.0 | 楼面 2 kN/m² |
| 3 | 风X | linear-static | 引用「风X」×1.0 | UX 向结点力 |
| 4 | 风Y | linear-static | 引用「风Y」×1.0 | UY 向结点力 |
| 5 | 温度 | linear-static | 引用「温度」×1.0 | 均匀升温 20 K |
| 6 | 屈曲参考 | linear-static | 引用「屈曲参考荷载」×1.0 | 仅作为屈曲的参考工况 |
| 7 | 模态 | modal | `numModes: 6`、`method: 'eigen'` | 质量源 = 材料密度（省略 `massSource`） |
| 8 | 反应谱 | response-spectrum | `modalCase: 模态`、CQC、ζ=0.05、**内联演示谱** | 谱点列见下；不是任何规范谱 |
| 9 | 屈曲 | buckling | `numModes: 1`、`referenceCase: 屈曲参考` | 参考工况无自重 |
| 10 | 时程 | time-history | 直接积分、线性、`dt=0.01 s`、`steps=500`、legacy `groundMotion` | UX 向、幅值 1 m/s²、周期 0.5 s 的正弦演示波 |

反应谱的内联点列（周期 s → 伪加速度 m/s²，线性插值）：

```text
0.00 → 1.5   0.10 → 3.0   0.20 → 3.2   0.30 → 3.0   0.50 → 2.2   0.75 → 1.5
1.00 → 1.1   1.50 → 0.7   2.00 → 0.5   3.00 → 0.3   4.00 → 0.2
```

### 3.2 三层框架示例（几何非线性）

| 工况 | 类型 | 参数 | 说明 |
|---|---|---|---|
| 几何非线性 | nonlinear-static | `solution: 'standard'`、`nonlinearity: 'geometric'`、`numSteps: 10`、`tolerance: 1e-4`、`maxIterations: 20`、`loadApplication: 'full'` | 引用「恒活折算」7 kN/m²（无自重） |

### 3.3 三层框架示例（三阶段施工）

| 工况 | 类型 | 参数 |
|---|---|---|
| 恒载 | linear-static | 引用「恒载」×1.0（一次成型对照） |
| 三阶段施工 | staged-construction | 3 个阶段，见下 |

| 阶段 | `activateGroups` | `activates` | `loads` |
|---|---|---|---|
| 第 1 阶段：1F | `1F` | 12 块只导荷虚面 | 施工恒载-1F ×1.0 |
| 第 2 阶段：2F | `2F` | — | 施工恒载-2F ×1.0 |
| 第 3 阶段：3F | `3F` | — | 施工恒载-3F ×1.0 |

三个编组共激活 27 柱 + 36 梁 = 63 个 2 结点构件，恰好覆盖全部结构构件；
虚面不派生单元、不参与阶段激活（平台对只导荷面的既有语义）。

### 3.4 荷载组合（仅主样本）

| 组合 | 种类 / 类别 | 系数 |
|---|---|---|
| 组合1：1.2恒+1.4活 | linear-add / fundamental | 恒载 1.2、活载 1.4 |
| 组合2：1.0恒+1.0风X | linear-add / fundamental | 恒载 1.0、风X 1.0 |
| 组合3：1.0恒+1.0风Y | linear-add / fundamental | 恒载 1.0、风Y 1.0 |
| 组合4：1.2恒+1.4活+0.84风X | linear-add / fundamental | 恒载 1.2、活载 1.4、风X 0.84（= 0.6 × 1.4） |

组合只引用线性静力工况，可以按 `CaseResult` 叠加（ADR-0024 §4）。

### 3.5 明确未列入的类型

`moving-load` / `steady-state` / `psd` / `hyperstatic` 在 `CASE_TYPES` 里已声明但
**没有求解实现**（`NOT_IMPLEMENTED_CASE_TYPES`）。本示例**不写入**它们：
声明了也只会被 `validateForAnalysis` / 求解器显式拒绝；把它们装成"可算"是最危险
的一类错误。

## 4. 怎么打开

### 4.1 生成并安装到演示工作区

```bash
pnpm run build
node examples/bio-demo-web/scripts/make-three-story-frame.mjs
```

脚本会：

1. 构建三份文档；
2. 每份都跑 `validateProjectDocument`（0 error）与 `derive()`（不通过就退出，不写盘）；
3. 写仓库样本 `examples/bio-demo-web/examples/three-story-frame{,-nonlinear,-staged}.project.json`；
4. 安装到工作区根目录
   `<BIO_WORKSPACES_DIR || BIO_WORKSPACE_DIR || <repo>/bio-workspaces>/<项目名>/project.json`。
   目标文件已存在且内容不同时，**先备份**为 `project.json.bak-<时间戳>` 再写，绝不静默覆盖。

演示服务启动时把工作区根指过去即可：

```bash
cd examples/bio-demo-web
BIO_WORKSPACE_DIR=/home/zhuoju36/software-automation/bio-wt/p82/bio-workspaces \
PORT=5201 node server.ts
```

然后在页面左上角工作区列表选择「三层框架示例」（以及两个伴生工作区）。

### 4.2 直接打开样本 JSON

三份样本都是 v6 `project.json`，也可以在「文件 → 打开」里直接选样本文件（内容与
工作区实例逐字节相同）。工作区实例不入库（`.gitignore` 的 `bio-workspaces/`），
样本入库供审查 / 复现。

## 5. 已知限制（必须连同结果一起读）

1. **本示例的屈曲参考工况不含自重**（这不是能力限制：参考工况带 `gravity ≠ 0`
   时，适配层会用内核自重一致荷载折成等效结点力并入屈曲的线性状态，见
   `#gravityEquivalentNodalLoads`）。示例里的「屈曲参考」是单独的无自重面荷载
   工况，屈曲因子 449.9 是**相对这份 5 kN/m² 参考荷载**的特征值，不是规范意义
   的设计屈曲荷载。
2. **非线性工况不含构件自重**。内核非线性 / 弧长入口没有重力项
   （`loadcase-gravity-in-nonlinear`），带自重的工况会被显式拒绝。所以非线性样本
   用「恒活折算」7 kN/m²（恒载 5 + 活载 2），**不含**梁柱 / 楼板自重。
   与恒载线弹性结果对比时，请记住这一项差异（恒载工况含自重）。
3. **反应谱 / 时程是演示数据，不是规范值**：
   - 反应谱是手写点列，不对应 GB / EC8 / ASCE 任何一条谱；
   - 时程是 UX 向、幅值 1 m/s²、周期 0.5 s 的正弦波，不是真实地震记录；
   - 结果只能用于"看平台能算什么、曲线长什么样"，不能用于设计。
4. **反应谱没有结果视图**。求解器内部会先解模态再做谱组合，`/api/solve` 的
   `statuses` 里反应谱可以是 `finished`；但演示宿主的结果契约
   （`SolveResponse`）只序列化静力 / 模态 / 屈曲 / 时程结果，**不携带
   `responseSpectrum`**，工作台也没有反应谱结果面板。这是**宿主 / 结果契约的
   能力缺口**，不是谱算不出来。要对谱值做数值验证，需要另外从求解器结果直接读
   （当前演示宿主没有这个入口）。
5. **三阶段施工已可在演示宿主求解，但结果是「阶段累计投影」**。演示宿主
   通过 `POST /api/solve/staged` 桥接工作台的 `runStaged()`，功能区
   「逐阶段求解」可用。结果页把每个阶段末的**累计**位移 / 反力 / 端力投影为
   一条结果工况（下拉项带「阶段」后缀，默认最后一个阶段）；施工阶段容器工况
   在工况树里标为已完成。只有施工阶段工况的文档（例如 `two-story-staged`）点
   普通「求解」会自动走逐阶段；本三阶段样本还包含 `linear-static` 工况，普通
   「求解」仍会把两类工况混在一起并失败，请使用「逐阶段求解」或运行选中普通工况。
   单工况 `POST /api/solve` 对施工阶段工况**仍返回可操作的 422**，防止误当一次性
   分析。

   已知边界：阶段结果不落一次性结果槽、不持久化、不进入组合 / 使用阶段验算；
   单构件 / 节点结果面板仍只支持静力工况；结果工况选择的阶段与阶段树的显示
   筛选目前相互独立，选择中间阶段时未激活构件仍以完整模型显示（累计位移 / 内力
   为 0）。完整的阶段结果显示 / 阶段验算仍需后续工作。
6. **壳的阶段化未实现**。内核只支持壳在第 1 阶段激活（`stage-shell-member`），
   所以三阶段样本的楼面是 `behavior: 'none'` 的只导荷虚面（把 45° 屈服线荷载传到
   周边梁），没有壳刚度 / 质量。真实 120mm 壳板由主样本演示（一次性分析）。
7. **温度只在主样本里**。`温度` 是 linear-static 工况；非线性文档派生共旋单元，
   共旋单元没有温度状态量（`temperature-element-unsupported`），所以温度不能与
   非线性共存于同一文档。
8. **耗时**：本机（femrs wasm）服务端求解耗时的**典型值**（`elapsedMs`，
   不同运行有 ± 数十 ms 波动）：恒载约 100 ms、活载约 100 ms、模态约 100 ms、
   时程约 120–330 ms、屈曲约 170 ms、反应谱约 160 ms；
   一次求解全部 10 条工况约 0.4–0.5 s；几何非线性约 1.1–2.0 s。
   时程 500 步 + 36 结点规模很小；非线性 / 施工阶段的耗时随步数与构件数增长，
   真实工程会明显更慢。

## 6. 实测结果（本机，2026-11-27）

以下数字来自 `docs/ui-mockups/real/p145-acceptance.mjs` 的同一台机器、同一份内核；
完整日志与截图见同目录 `p145-verify-log.txt` 与 `p145-*.png`。

### 6.1 恒载线性静力

- 最大竖向位移 **0.934 mm**（向下，屋盖角部附近）；
- 竖向反力合计 **4979.9 kN**，与自重 + 楼面恒载的估算量级一致
  （板 2160 kN + 梁 972 kN + 柱 607 kN + 板自重 1296 kN ≈ 5035 kN，差约 1%）；
- 最大水平位移约 **0.003 mm**（对称重力荷载下接近零）。

### 6.2 活载

- 最大竖向位移 **0.178 mm**。

### 6.3 模态（6 阶，质量源 = 材料密度）

| 阶 | 频率 (Hz) |
|---|---|
| 1 | 4.115 |
| 2 | 4.115 |
| 3 | 4.561 |
| 4 | 11.564 |
| 5 | 11.564 |
| 6 | 12.767 |

前两阶是水平平动（X / Y 对称，频率相同），第 3 阶是扭转；与 3 层、12 m × 12 m
的规则框架量级一致。

### 6.4 时程（直接积分，dt=0.01、500 步、UX 演示波）

- 位移峰值 **|ux| ≈ 3.55 mm**（屋盖角部，UX）；
- 竖向峰值 ≈ 0.064 mm；
- 结果面板显示峰值表 + 时间-位移曲线（canvas），曲线横轴 0–5 s。

### 6.5 屈曲（1 阶，参考无自重 5 kN/m²）

- 屈曲因子 **449.93**（相对参考荷载；见 §5 第 1 条，不是设计值）。

### 6.6 几何非线性（standard，10 步，7 kN/m²）

- 最大竖向位移 **0.621 mm**；
- 最大水平位移 ≈ 0.002 mm；
- 服务端耗时约 1.1–2.0 s，10 个增量步全部收敛（求解器状态 `finished`）。

### 6.7 反应谱

- 服务端 `statuses`：`模态 = finished`、`反应谱 = finished`，无 `problems`；
- 由于 §5 第 4 条的宿主结果契约缺口，界面没有谱结果可展示。

### 6.8 三阶段施工

- 文档派生通过：3 个阶段子模型 33 / 66 / 99 单元，结点 30 / 51 / 72，
  活动集单调增长；
- 演示宿主已通过 `/api/solve/staged` 桥接 `runStaged()`；结果页可切换三个阶段末的
  累计结果，默认第 3 阶段，阶段名带「阶段」后缀；
- 单工况入口仍返回 §5 第 5 条的 422 可操作原因（不伪造一次性结果）。

## 7. 复现

```bash
# 1. 生成（同时校验 + 派生；失败不写盘）
pnpm run build
node examples/bio-demo-web/scripts/make-three-story-frame.mjs --dry-run   # 只看报告
node examples/bio-demo-web/scripts/make-three-story-frame.mjs             # 写样本 + 工作区

# 2. 真机验收（自起服务、独立端口、隔离 /tmp）
node docs/ui-mockups/real/p145-acceptance.mjs
```

样本文件：

- `examples/bio-demo-web/examples/three-story-frame.project.json`（50.3 KB）
- `examples/bio-demo-web/examples/three-story-frame-nonlinear.project.json`（25.7 KB）
- `examples/bio-demo-web/examples/three-story-frame-staged.project.json`（31.3 KB）

## 8. 相关 ADR

- `docs/adr/0017-struct-core-and-specializations.md`（三层数据、分组、截面引用化）
- `docs/adr/0022-construction-stages.md`（施工阶段：阶段子模型与自重范围）
- `docs/adr/0024-load-cases-as-analysis.md`（工况即分析、依赖图、组合）
- `docs/adr/0026-table-waveform-and-ground-motion.md`（时程与地面运动）
- `docs/adr/0036-staged-construction-by-group.md`（按显式编组激活）
