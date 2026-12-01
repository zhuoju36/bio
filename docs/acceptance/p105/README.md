# P105 验收：质量源支持线 / 面荷载转质量 + 转动附加质量数值对拍

分支 `feat-mass-followup`，基线 `main@a3b3191`，worktree
`/home/zhuoju36/software-automation/bio-wt/mass-followup`。

本期把「荷载样式 → 质量」从**仅 NodalLoad** 扩展到 **global-Z 的线荷载 / 面荷载**，
并用真实 femrs WASM 证明**转动附加质量（rX/rY/rZ，kg·m²）确实进入质量矩阵**。
legacy `spec.massSource`（`dead` / `dead+live`）语义与旧文档结果不变；新规则只对
命名质量源 `spec.massSourceName` 生效。

## 1. 契约与换算规则

### 1.1 支持范围

`MassSourceDef.loadPatterns` 引用的样式里：

| 荷载 | 方向 | 规则 | 单位 |
|---|---|---|---|
| `NodalLoad` | 只看全局 Z 分量 `fz` | `m = \|fz\| × factor / g`，加到该结点**三个平动分量** | N → kg |
| `LineLoad` | **仅 `global-Z`**（正负取绝对值） | `m = \|q\| × 构件长度 × factor / g`，**两端各一半**（i / j） | N/m、m → kg |
| `SurfaceLoad` | **仅 `global-Z`**（正负取绝对值） | `m = \|q\| × 面积 × factor / g`，**各角点均分**（n 个角点每点 1/n） | N/m²、m² → kg |
| 温度 / 应变 / 强制位移 / 其它 kind | — | 显式拒绝 | — |
| 线 / 面的其它方向（`local-*`、`global-X/Y`） | — | 显式拒绝 | — |

- `g = STANDARD_GRAVITY = 9.80665 m/s²`（与既有 NodalLoad 转质量一致，不另编口径）；
- 同一结点 / 同一分量多条来源（多个样式、附加质量、重复引用）**求和**，不覆盖；
- `factor` 乘到转出的质量上，缺省 `1`，必须有限非负；
- 空集度 / 零面积等**零质量不产生节点质量**（不写全零记录）；
- `selfWeight=false` 且没有任何质量贡献仍显式失败 `mass-source-empty`。

### 1.2 分配假设（明确简化，不是 SAP tributary）

线 / 面荷载采用**「长度 / 面积合力均分」**：

- 线荷载只保证 `Σ 两端质量 = |q|·L/g`，不按梁上荷载图式或从属面积分配；
- 面荷载只保证 `Σ 角点质量 = |q|·A/g`，对角点等分，不按屈服线 / 从属面积分配；
- 面积用 **Newell 法向量模 / 2**（任意平面多边形 n ≥ 3；文档当前的面是 4 角点，
  运行时多于 4 点也能算），与「多边形 / 三角剖分」等价于投影面积；
- 需要 tributary 精确分配时，请显式给出 `addedMasses`。

### 1.3 错误码（校验器与派生共用一份规则）

单条荷载的可转质量判断在
`packages/bio-struct-analysis/src/mass-sources.ts` 的 `massSourceLoadIssue`，
文档校验、store 写入口与派生层共用：

| 错误码 | 触发 |
|---|---|
| `mass-source-pattern-kind-unsupported` | 温度 / 应变 / 强制位移 / 未知 kind；文案说明「不是重量，不能按 /g 折算」 |
| `mass-source-pattern-direction-unsupported` | 线 / 面荷载方向不是 `global-Z`；点名样式、荷载下标与方向 |
| `mass-source-pattern-geometry-invalid` | 线荷载挂到非 frame、面荷载挂到非 surface、面不足 3 角点 / 面积 ≤ 0 / 非有限 |
| `mass-source-pattern-load-invalid` | `q` 非有限数、NodalLoad 施加点非法 |
| `load-factor-overflow` | `|q|×长度/面积×factor` 溢出 |

同一质量源里混合合法 / 非法荷载时，派生失败并点名**具体是哪条**（样式名与
`loads[i]`），不静默跳过任何一条。旧文档的 legacy 质量源不经过这些规则。

## 2. 派生 / IR / 适配层

- IR 形状未变：`CaseMassSource { selfWeight, nodalMasses: {node, values[6]}[] }`；
- 派生（`derive.ts`）：
  - 线荷载：`resolveAnchor(i/j)` 落到共享结点，两端各 `total/2`；
  - 面荷载：`corners`（缺省退回 ≥3 个 `points`）→ Newell 面积 →
    `locateNode` 每个角点 → 每点 `total/n`；
  - 6 分量里只加前三个平动（每个都加同一个 m），转动不自动加密；
- 适配层（`FemrsSolver`）未改：仍按工况把 `values[0..5]` 逐分量交给
  `addNodalMass(node, comp, mass)`（0..2 平动 kg、3..5 转动 kg·m²）。

## 3. 数值对拍（真实 femrs WASM）

### 3.1 线 / 面荷载转质量（与「直接附加到端点 / 角点」同频）

模型：`E=3e10 Pa、b=0.3、h=0.6、L=6 m、ρ=2500 kg/m³`，根端固定、端部只放开 UX。

| 工况 | 结果 |
|---|---|
| 端点附加 `m = 3059.15 kg` | 86.325896 Hz |
| 线荷载 `q=-10000 N/m`、global-Z（合力 60000 N，两端各 3059.15 kg） | 86.325896 Hz（与附加质量同频，误差 < 1e-12） |
| 角点附加 `m = 611.830 kg`（板 6×4 m） | 249.585671 Hz |
| 面荷载 `q=-1000 N/m²`、global-Z（合力 24000 N，4 角点各 611.830 kg） | 249.585671 Hz（误差 < 1e-12） |

### 3.2 转动附加质量（不是被忽略）

单自由度扭转：悬臂根固定、端部只放开 RX，`J` 用 `addedMasses.rX` 给出。

| 工况 | 一阶扭转频率 |
|---|---|
| 只有材料密度、无 rX | 内核报 **0**（材料密度 lumped mass 只含平动，扭转自由度无质量） |
| `selfWeight=false` + `rX=100 kg·m²` | 85.020510 Hz |
| `selfWeight=false` + `rX=400 kg·m²` | 42.510255 Hz（**恰好 1/2**） |
| `selfWeight=true` + `rX=100` | 85.020510 Hz（与无密度 + rX 相同 → 密度不贡献转动惯量） |

平动 + 转动组合（端部同时放开 UX / RX，`selfWeight=true`）：

| 工况 | 频率 |
|---|---|
| 无附加质量 | 129.9495 Hz（仅平动） |
| `mX=1000` + `rX=100` | 85.0205 Hz（扭转）+ 98.4935 Hz（平动） |
| 理论平动 `√(k/(m₀+1000))/2π` | 98.4935 Hz |
| `selfWeight=false` + `mX=1000` + `rX=100` | 85.0205 Hz（扭转不变）+ 150.9876 Hz（平动只由 1000 kg 决定） |

结论：`rX/rY/rZ` 分量进入 femrs 质量矩阵；`kg·m²` 单位与内核 `add_nodal_mass`
的「comp 3..5 = 转动自由度」语义一致，文档/适配层无需改单位。

> 观察（P321 已修复）：femrs 适配层在只给 `b/h` 的手工 IR 上曾用
> `J ≈ 0.229·b·h³` 的旧近似，约为 Saint-Venant 扭转常数的 4 倍；派生管线从截面
> registry 取 `J`（300×600 矩形为 0.003699 m⁴）。因此手工 IR 的**绝对**扭转频率
> 与真机不同，但「J×4 → 频率÷2」的比值对拍不受影响。P321 起
> `rectanglePrincipalMoments` 改为与截面 registry 同一份
> `rectTorsionConstant`（长边³×短边，b/h 互换严格对称），手工 IR 里的字面常量
> 仍保留在旧测试中作为**输入基准**，不代表当前适配层公式。

## 4. 真机验收（demo server 5149，headless Chromium 1600×1000）

服务端：

```bash
PORT=5149 \
BIO_DATA_DIR=/tmp/p105-data \
BIO_WORKSPACE_DIR=/tmp/p105-workspaces \
FEMRS_MODULE=/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js \
node examples/bio-demo-web/server.ts
```

UI 与定义端点走同一份 `massSourceDefinitionIssues`；下列线路均通过服务端校验并
真实调用 femrs。

### 4.1 线荷载（门式刚架）

- 新建样式「线荷载-竖向」：`LineLoad { member: 2, direction: 'global-Z', q: -20000 }`
  （B1 长 3 m，合力 60000 N → 质量 6118.3 kg，两端各 3059.15 kg）；
- 新建质量源「线荷载质量源」引用该样式，模态阶数 3；
- 工况树右键「模态-线荷载」→「运行此工况」：

| 工况 | 一阶频率 |
|---|---|
| 模态-默认（材料密度） | 5.776943 Hz |
| 模态-线荷载（global-Z 线荷载转质量） | **3.554731 Hz** |

### 4.2 面荷载（四边简支方板）

- 先在材料 C30 上补 `density=2500`（该夹具原本没有密度，模态无法求解）；
- 新建样式「面荷载-竖向」：`SurfaceLoad { member: 1, direction: 'global-Z', q: -10000 }`
  （1.5 m × 1.5 m 壳 → 面积 2.25 m²，合力 22500 N）；
- 质量源「面荷载质量源」引用该样式；工况树全部求解：

| 工况 | 一阶频率 | 二阶频率 |
|---|---|---|
| 模态-默认 | 34.636133 Hz | 85.519455 Hz |
| 模态-面荷载 | **33.949720 Hz** | **79.254989 Hz** |

### 4.3 转动附加质量（悬臂梁）

- 质量源「扭转惯量 J=100」：`addedMasses: [{ target: {member:1,end:'j'}, components: [0,0,0,100,0,0] }]`；
- 「扭转惯量 J=400」同理 `rX=400`；
- 工况树右键「模态-J100」运行：

| 工况 | 模态（前 4 阶，Hz） |
|---|---|
| 模态-默认（4 阶） | 3.245573、6.472280、129.949467（无质量扭转模态被内核丢弃，只返回 3 阶） |
| 模态-J100 | 3.245573、6.472280、**42.448332**、129.949467 |
| 模态-J400（API 求解） | 3.245573、6.472280、**21.224166**、129.949467 |

`J` 增大 4 倍、扭转频率恰好减半；且新增的 42.45 Hz 模态振型只有端点 RY 分量
非零（纯扭转），证明转动惯量真正进入了质量矩阵。

### 4.4 方向错误（行内提示，不保存）

在面荷载质量源里把样式改成夹具自带的「面荷载样式」（`local-z`），对话框立即显示：

> 样式 面荷载样式 里的 surface 方向是 local-z：质量源转质量暂只支持 global-Z
> （全局竖向）的线 / 面荷载；local 与 global-X/Y 方向不能按 /g 折算。

「确定」按钮保持禁用；不会写出非法定义。

### 4.5 截图

- `p105-01-mass-line.png` — 线荷载质量源对话框：样式「线荷载-竖向（dead）」、
  系数 1、底部「被 1 个工况引用」；
- `p105-02-mass-surface.png` — 面荷载质量源对话框：样式「面荷载-竖向（dead）」；
- `p105-03-torsional.png` — 悬臂梁「模态-J100」结果：新增 42.4 Hz 扭转模态；
- `p105-04-error.png` — 选择 `local-z` 面荷载样式后的行内错误（global-Z 指引）。

## 5. 测试与检查

| 项 | 结果 |
|---|---|
| `pnpm build` / `tsc -b` | 通过 |
| `pnpm typecheck` | 通过 |
| `pnpm test` | 通过：src 2907 / test 289 / workbench 840 / demo 630 |
| `check:styles` | 新增违规 **0**（266 文件扫描） |
| i18n 覆盖率 | 66.5%（新增中英各 2 条后保持） |
| src 基线 | 2907 ≥ 任务基线 2897；test 289 / workbench 840 / demo 630 与基线一致 |
| analysis | 854（基线 854，未放宽；同一测试扩为线 / 面 / 温度 / 方向） |
| model | 535（基线 529，+6） |
| solver-femrs | 383（新增线 / 面 / 转动对拍 4 个集成用例） |
| norm-cn | 156（未改） |

新增 / 修改测试：

- `packages/bio-struct-analysis/src/validate-document.test.ts`：
  global-Z 线 / 面荷载接受、`local-z` 方向拒绝、温度按种类拒绝；
- `packages/bio-struct-model/src/derive-mass-source.test.ts`：
  线荷载长度 × 集度 / 两端均分、factor、面荷载 Newell 面积 / 角点均分、
  local 方向拒绝、混合样式点名 `loads[1]`、零集度不产生节点、温度 / 应变 /
  强制位移继续拒绝；
- `packages/bio-struct-solver-femrs/src/mass-source.integration.test.ts`：
  线荷载 / 面荷载转质量与端点 / 角点附加质量**同频**（<1e-12）、
  `rX×4 → 频率÷2`、密度不含转动惯量、平动 + 转动组合的解析对拍；
- `packages/bio-plugin-struct-workbench/client/test/mass-source-dialog.test.js`：
  对话框纯函数层接受 global-Z 线 / 面、拒绝 local 方向并给出 global-Z 指引；
- i18n：`workbench.mass-source.pattern-kind` 文案更新，新增
  `workbench.mass-source.pattern-direction`，中英各 1 条。

## 6. 遗留 / 边界

- **不做精确 tributary**：长度 / 面积合力均分只是守恒的简化规则，不实现 SAP 的
  从属面积 / 屈服线分配；楼板导荷自动转质量仍不在本期。
- **只支持 global-Z**：`local-*` 需要单元局部轴，`global-X/Y` 是水平作用；
  两者继续显式拒绝（校验 + 派生各一道）。
- **温度 / 应变 / 强制位移**不是重量，不能按 `/g` 折算，继续拒绝。
- **线荷载只接受 frame、面荷载只接受 surface**；挂错构件显式报
  `mass-source-pattern-geometry-invalid`。
- **面 >4 角点**：面积 / 均分算法支持 n≥3，但当前文档契约 `corners` 恰好 4 点；
  多点多边形属算法预留，不新增编辑器。
- **材料密度不含转动惯量**（femrs lumped mass 只给平动）：需要扭转模态时必须在
  `addedMasses` 里显式给 `rX/rY/rZ`，否则该自由度无质量、内核返回 0 阶频率。
- 未改 femrs Rust、未改锁同步 / 属性面板 / 设计系统；legacy `dead` / `dead+live`
  结果逐位不变。
