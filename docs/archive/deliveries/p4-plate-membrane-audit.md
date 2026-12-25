# P4 审计报告：plate / membrane 面行为

- **日期**：2026-11-26
- **审计分支**：`bio` `feat-p4-audit`（基线 `main@5eda23f`）
- **内核基线**：femrs `main@927c16c`（只读审计；原型在独立 worktree `feat-p4-plate-membrane`（`66d6db0`））
- **结论**：可行，但**不是「加两个单元」这么简单**。必须同时交付内核的
  **轴对齐面零刚度自由度自动约束**，否则纯板/纯膜模型必奇异、P4 不可用。
  P4.1 只支持**轴对齐面**；倾斜面需要有方向约束的 P4.2，不能在本期糊过去。
- **推荐**：IR 独立类型 `plate4` / `membrane4` + 内核共享 `ShellBehavior`
  行为变体（精确子集，禁止缩放）+ 轴对齐面零对角自动约束 + P4.1 只做线性。
- **是否改生产代码**：否。BiO 主分支行为未变（仍 fail-closed）；femrs 主
  工作副本未改；原型只在独立 worktree/分支。

## 0. 交付物与提交

| 仓/分支 | 提交 | 内容 |
|---|---|---|
| BiO `feat-p4-audit` | `7905b34` | ADR-0029 + 审计报告初稿 + ADR 索引 |
| BiO `feat-p4-audit` | `b401b83` | 修正：记录原型提交、轴对齐边界、倾斜面反例、自由度语义澄清 |
| BiO `feat-p4-audit` | `2915593` | 轴对齐判据收紧为「法向沿全局轴；面内 e1/e2 任意」 |
| femrs `feat-p4-plate-membrane` | `66d6db0` | `ShellBehavior` 原型 + 10 条测试（独立 worktree，不合并） |

BiO 的 `packages/**` 与 `examples/**` **没有任何改动**；`main` 的 P4
fail-closed 行为保持不变。femrs 主工作副本（`/home/zhuoju36/software-automation/fem-rs`）
未改。

---

## 1. 审计范围与方法

| 维度 | 方法 |
|---|---|
| femrs 单元 | 读 `shell4.rs` / `shell3.rs` / `shell4_corotational.rs` / `element/mod.rs`；核对刚度、质量、面荷载、温度、几何刚度 |
| femrs 求解 | 读 `assembly.rs` / `analysis.rs` 的自由度状态、零能/奇异处理、模态 |
| BiO 契约 | 读 `document.ts` / `element-types.ts` / `derive.ts` / `validate-document.ts` |
| BiO 适配 | 读 `bio-struct-solver-femrs/src/solver.ts` 的壳构造、面荷载、温度、质量、分析路径 |
| UI/诊断 | 读 `struct-snapshot.ts` / `derived-warnings.ts` 的 fail-closed 原文透传 |
| 原型 | 独立 femrs worktree：`ShellBehavior` + 8+1 条单元/模型级测试 |

**基线状态**：`git status --short` 为空（BiO `feat-p4-audit`），femrs 主
worktree 未改。

---

## 2. 现状（已核实）

### 2.1 femrs `Shell4` 的刚度构成

`femrs/crates/fem-core/src/element/shell4.rs`：

```text
局部系 (e1,e2,e3)：e1 = p2−p1 单位向量
                    e3 = normalize((p3−p1)×(p4−p2))
                    e2 = e3×e1
├─ 膜   Q4 平面应力  局部 (u,v)    D_plane，厚度 t       2×2 Gauss
├─ 弯   MITC4 板     局部 (w,θx,θy) Db = D_plane·t³/12   2×2 Gauss
├─ 剪   MITC4 协变    局部 (w,θx,θy) Ds = 5/6·G·t        2×2 Gauss
└─ 钻孔 θz 人工小刚度 = drilling_factor × max|K_loc 对角|，缺省 1e-4
```

- 每节点 **6 自由度** `(u,v,w,θx,θy,θz)`，`comps = [0,1,2,3,4,5]`；
- 刚度矩阵 `K_global = Tᵀ K_local T`，T 是每节点 3×3 的 R 块对角；
- 翘曲四边形时 R **不是正交阵**（`e3` 与 `e1` 不垂直），这是有意的
  投影平面理想化（ADR-0021 §5.2）；
- 单元内力 `f_int = K·u − f_equiv`，扣掉压力/膜荷载/温度的等效节点力，
  保证反力平衡。

### 2.2 面荷载、温度、质量、几何非线性

| 能力 | 现状 | 关键代码 |
|---|---|---|
| 法向压力 | `pressure: Option<f64>`，N/m²，+n；2×2 Gauss 曲面面积向量；正负随节点 1→2→3→4 右手定则 | `pressure_load_global` |
| 面内牵引 | `membrane: Option<[q1,q2]>`，N/m²，沿局部 e1/e2；与压力独立、可同时存在 | `membrane_load_global` |
| 均匀温度 | `α·Δt` 自由膜应变；`f += t·Bmᵀ·σ0·|J|` | `thermal_load_global` |
| 温度梯度 | `κ0 = α·ΔT_g/t` 自由曲率；`f += Bbᵀ·M0·|J|` | `thermal_load_global` |
| 质量 | **仅平动**集中质量 `ρ·t·A/4` 到每节点 3 个平动分量；**无转动惯量** | `lumped_mass` |
| 自重 | `ρ·t·A·g/4` 作用到全局 Z 平动（`6i+2`）；重力方向固定全局 −Z | `self_weight` |
| 几何刚度 | 由膜内力 `(Nx,Ny,Nxy)` 作用在横向 w 上 | `geometric_stiffness` |
| 几何非线性 | 独立包装 `Shell4Corotational`（共旋 MITC4），**不支持温度**、**不支持几何刚度矩阵**、必须走非线性入口 | `shell4_corotational.rs` |

`Shell4Corotational` 复用线性 `Shell4` 的局部刚度（内部仍调同一套膜+弯+剪+
钻孔），面荷载入口与线性壳对齐，但温度显式 `NOT_IMPLEMENTED`（自由曲率在
当前构形的客观性未实现），`geometric_stiffness` 也 `NOT_IMPLEMENTED`。
**P4 如果要做共旋板/膜，不能直接复用这个包装**：纯板/纯膜在局部仍有零刚度
方向，而且膜的大位移需要几何刚度；这是 P4.2 的独立问题。

`Shell3`（ADR-0025）是 CST + DKT 的三角壳，**同样含膜 + 弯**，不是纯板/
纯膜；它的 6 自由度布局与 `Shell4` 一致，混用没问题，但不能拿它充当本任务
的「定向膜」或「纯板」。

### 2.3 BiO 如何构造 shell4

- 派生：`DEFAULT_RULES.elementTypeFor` 把 `surface.behavior='shell'` 映射到
  `shell4`；`nonlinear-static` / `arc-length` 映射到 `shell4-corotational`
  （`derive.ts`）；
- 属性：`propsFor` 给 `E/nu/thickness/density`，不碰截面；
- IR 契约：`SHELL4_ELEMENT_TYPE`（`element-types.ts`）声明
  `nodeCount=4`、`loadComponents=3`、`supportedLoadComponents=[0,1,2]`、
  `requiredProps=['E','nu','thickness']`；
- 适配：`solver.ts` 取 IR 的 `ElementLoad.components[q1,q2,q3]`：
  `q3 → addShell4(..., pressure)`，`q1/q2 → setShellMembraneLoad(id,q1,q2)`；
- 温度：`setElementTemperature(id, Δt, ΔT_g, α)`；共旋壳显式拒绝；
- 质量：`density` 传给 `addShell4`，自重由内核 `self_weight` 装配；
- 端力：全局 24 分量（4 节点 × 6）。

### 2.4 fail-closed 位置与 UI

| 位置 | 行为 |
|---|---|
| `packages/bio-struct-model/src/derive.ts:595-613` | `surfaceBehaviorNotImplemented` 生成两条错误；plate 说明「关掉膜会留下无刚度的面内自由度」；membrane 说明「quad4/tri3 是全局 XY 平面应力单元，不能表示倾斜面」 |
| 同上 `elementTypeFor`（约 1600-1630） | `case 'plate'/'membrane'` 直接 `throw` |
| 同上 `propsFor`（约 1626） | 同样 `throw`，防止自定义规则绕过类型选择 |
| `packages/bio-struct-analysis/src/document.ts:155-165` | 文档层注释明确 P1 fail-closed，等内核 |
| `examples/bio-demo-web/src/struct-snapshot.ts:232` | **透传派生错误原文**，不硬编码「未实现」；所以 UI 的「未实现（P4 内核）」来自上面错误消息 |
| `examples/bio-demo-web/src/derived-warnings.ts:134` | 同样的「为什么不能算」透传 |

**重要**：文档层**允许**写入 `surface.behavior='plate'|'membrane'`（编辑
端点不替派生裁决），派生层才失败。这符合「文档能打开、能改；不能算时
显式报告」的分层，P4 解锁时只需改派生/契约/适配，不需要改文档存储。

### 2.5 为什么现在不能直接改 `comps`

`plate` 的局部 u/v 是零刚度；`membrane` 的局部 w/θx/θy/θz 是零刚度。但
单元**必须**声明 6 个全局分量：局部轴随单元朝向变化，倾斜面上的板/膜会
用到全部 3 个全局平动与 3 个全局转动。把 `plate4` 的 `comps` 改成
`[2,3,4]` 只对**水平板**成立；对斜板/曲面会静默错。

femrs 装配层只剔除 `DofState::Unused`（没有任何相邻单元 `comps` 使用）与
`Released`。纯板节点的 u/v 虽然「被使用」，但对角线精确为 0；纯膜节点
的 w/θx/θy/θz 同理。**纯板模型无论怎么加支座，内部节点的 u/v 仍是零行，
整体刚度必奇异**；纯膜同理。原型用一条测试证实了这一点：

```text
expected singular error: Some(SingularMatrix("稀疏 LU 分解失败：sparse solver error: Singular"))
```

（`plate_without_inactive_dof_handling_is_singular`）

**更关键的反例（倾斜面）**：局部被抑制的自由度经旋转后分散到全局 u/v/w，
三个对角都可能非零，但平移块仍秩亏。原型实测（法向 `(1,1,1)/√3`）：

```text
倾斜板：diag = (1.780626780e9, 1.780626780e9, 1.780626781e9)，det = 0
倾斜膜：diag = (9.113247298e9, 4.989316804e9, 1.062271062e10)，det/scale³ ≈ 3.5e-17
```

所以「按对角为零自动约束」只对**轴对齐面**成立；倾斜面需要方向约束
（node axes / MPC），不能在本期用半成品糊过去。这是我们把 P4.1 限定为
**轴对齐面**、把倾斜面留到 P4.2 的直接原因。

---

## 3. 方案对比（摘要）

完整矩阵见 [ADR-0029](../../adr/0029-plate-membrane-elements.md) §3。

| 方案 | 刚度 | 自由度/奇异 | 荷载/温度 | 非线性 | 兼容 | 工作量 | 主要风险 |
|---|---|---|---|---|---|---|---|
| **A** 独立 `plate4`/`membrane4` | 精确子集 | 需零刚度处理 | 类型声明清晰 | 可扩展 | shell 不变 | 3–5 天（共享内核） | 代码重复（若复制） |
| **B** `shell4` 加开关 | 精确子集 | 需零刚度处理 | 开关与能力正交，易非法组合 | 状态爆炸 | 全开逐位不变 | 2–3 天（内核） | 契约漂移 |
| **C** shell4 + 凝聚/约束 | 受约束影响 | 约束可避开但过度约束 | 需手工映射 | 不可扩展 | **可能改变共享节点结果** | 2–4 天但验证面大 | 静默过度约束 |

**推荐：A 的契约（IR 两个独立类型）+ B 的内核（共享 `ShellBehavior` 行为
变体）。**

被否方案（详见 ADR §6）：

- 把另一部分刚度乘小系数 → 伪刚度、巨大伪位移、掩盖建模错误；
- 纯板 `comps=[2,3,4]` → 只对水平板成立；
- 全局固定 u/v 或 w → 混合模型过度约束；
- 用 `Tri3`/`Quad4` 当膜 → 全局 XY 平面应力，不能表示倾斜面；
- 不处理零刚度、要求用户自己加支座 → 纯板内部仍奇异，不可用；
- 纯板 = 膜刚度取极大（刚性隔板） → 不是「无膜刚度」，改变混合结构受力。

---

## 4. 推荐方案的自由度/奇异处理（核心）

**保留 6 自由度/节点，改变的是「单元贡献哪些刚度」，不是节点布局。**

```text
plate4     : 局部 (w,θx,θy) 完整弯曲+剪切；局部 (u,v) 精确 0；θz 精确 0
membrane4  : 局部 (u,v) 完整膜；局部 (w,θx,θy) 精确 0；θz 精确 0
```

**P4.1 的使用范围：轴对齐面**（法向沿 ±X/±Y/±Z；面内方向任意）。
此时被抑制的局部自由度精确落在确定的全局分量上：

```text
水平板 (法向 Z)  → 抑制全局 u,v,θz        → 分量 0,1,5
竖直板 (法向 X)  → 抑制全局 Y,Z,θx        → 分量 1,2,3
竖直板 (法向 Y)  → 抑制全局 X,Z,θy        → 分量 0,2,4
水平膜 (法向 Z)  → 抑制全局 w,θx,θy,θz    → 分量 2,3,4,5
竖直膜 (法向 X)  → 抑制全局 X,θx,θy,θz    → 分量 0,3,4,5
竖直膜 (法向 Y)  → 抑制全局 Y,θx,θy,θz    → 分量 1,3,4,5
```

倾斜面（法向不沿全局轴）在**派生/IR 层显式 fail-closed**
（`inclined-surface-requires-p4-2`），不进入求解；P4.2 再设计方向约束
（node axes 需处理支座/荷载投影；MPC 需验证模态/非线性路径）。

轴对齐面的零对角自动约束规则（建议写进内核 `assemble` 的约束构造）：

```text
前置：模型只含轴对齐的 plate4/membrane4（否则派生层已 fail-closed）
对每个系统自由度 d：
  若 diag(K)[d] == 0
  且 至少一个相邻 plate/membrane 声明该全局分量为 suppressed
  且 d 没有弹簧 / MPC
  则：
    若 |F_applied[d]| + |F_equiv[d]| > 0 → INVALID_MODEL（荷载无传力路径）
    否则                               → fixed[d] = true（隐式支座）
```

关键点：

1. **只对声明生效**：不是「任何零对角都自动固定」，避免改变松弛索、仅受拉
   单元等既有非线性语义；
2. **荷载检查**：自动约束的自由度上有荷载 → 显式报错，不能静默甩给支座；
   例如纯膜上的法向压力、纯板上的面内牵引、竖向纯板的自重；
3. **混合节点**：板/膜与框架/壳共享时，其他单元提供刚度 → 不自动约束，
   板/膜贡献 0，这是正确的「不参与另一方向受力」；
4. **结果标注**：自动约束的自由度应在结果/诊断里列出（`auto-constrained`），
   用户能区分「我加的支座」与「因为无刚度被补的约束」；
5. **不引入人工小刚度**：纯板/纯膜不继承 shell 的钻孔刚度；θz 精确 0，
   由上面的机制处理。这样「纯」字成立，且不会把荷载错误伪装成有刚度。

**为什么「面内自由度约束」不是更简单的默认定义**：把 u/v 固定为 0 的
「约束」会在混合模型里把与板共享节点的框架面内位移一起钉死；正确的做法
是「单元不贡献刚度，整体是否有其他刚度来源决定是否需要补约束」。

> **对用户问题的直接回答**：纯板/纯膜区域里，自动约束的效果**等价于**
> 「把被抑制的面内（板）或横向（膜）自由度约束为 0」；这与用户允许的
> 「平面内自由度约束」定义一致。区别在于：只有**没有其他刚度来源**时才
> 自动约束；与框架/壳共享节点时，后者提供刚度，板/膜不约束它、也不贡献
> 刚度——这才是「无膜刚度 / 无弯曲刚度」的混合行为。

**P4 验收前提**：如果不接受上面的自动约束，纯板/纯膜模型不可用，P4 不能
算完成。如果 CTO 要求 P4.1 就支持倾斜面，则必须先定方向约束方案，工作量
至少 +5–8 人日；本文按「P4.1 轴对齐面」排期。

---

## 5. 其它能力语义（P4.1）

| 能力 | plate4 | membrane4 | 说明 |
|---|---|---|---|
| 面朝向 | 仅轴对齐 | 仅轴对齐 | 倾斜面在派生/IR 层 fail-closed；P4.2 方向约束 |
| 法向压力 q3 | ✅ | ❌ 显式拒绝 | 膜无横向刚度；IR `supportedLoadComponents=[2]` |
| 面内牵引 q1/q2 | ❌ 显式拒绝 | ✅ | 板无膜刚度；IR `supportedLoadComponents=[0,1]` |
| 自重 | 仅当重力在板平面外时有意义 | 仅当重力在膜平面内时有意义 | 内核按全局 Z；落到零刚度自由度 → 自动约束的荷载检查报错 |
| 均匀温度 Δt | ❌ 显式拒绝 | ✅ | 板无膜刚度，均匀温度不产生应力；接受但无效果会误导 |
| 温度梯度 ΔT_g | ✅ | ❌ 显式拒绝 | 膜无弯曲 |
| 质量 | ✅ 平动集中质量，无转动惯量 | ✅ 同 | 被自动约束自由度上的质量随自由度消去 |
| 几何刚度 Kg | 0（无膜内力） | 0（无横向位移） | 纯板不能算面内受压屈曲；纯膜不能算横向失稳 |
| 几何非线性 | ❌ P4.1 | ❌ P4.1 | 共旋板/膜是 P4.2；张拉膜找形必须等 P4.2 |
| 线性静力 | ✅（轴对齐面） | ✅（轴对齐面） | 主路径 |
| 模态 | ✅（轴对齐面） | ✅（轴对齐面） | 需基准对拍 |
| P-Δ / 屈曲 / 非线性 / 时程 | ❌ 显式拒绝 | ❌ | 适配层按类型拒绝，不静默换 shell |

**诚实边界**：线性膜足够覆盖建筑结构最常见的「剪力墙、楼板平面内隔板」；
张拉膜/索膜的几何非线性不在 P4.1，不能拿线性膜冒充。

---

## 6. 最小原型（已完成）

### 6.1 位置与分支

- femrs worktree：`/home/zhuoju36/software-automation/fem-wt/p4-audit`
- 分支：`feat-p4-plate-membrane`，基线 `927c16c`，提交 `66d6db0`
- 改动：
  - `crates/fem-core/src/element/shell4.rs`：新增 `ShellBehavior`
    `{Shell, Plate, Membrane}` + `with_behavior`；`local_stiffness` 按行为
    只组装膜/弯剪项；钻孔刚度只在 `Shell` 行为加；
  - `crates/fem-core/tests/plate_membrane.rs`：10 条测试。
- **没有改** BiO 生产代码；**没有改** femrs 主工作副本；wasm/IR/适配层
  未接（原型只证明内核刚度构成可行）。

### 6.2 复现命令

```bash
cd /home/zhuoju36/software-automation/fem-wt/p4-audit
export PATH=$HOME/.cargo/bin:$PATH
export CARGO_TARGET_DIR=$PWD/target          # 独立 target，避免与主仓构建产物交叉
cargo test -p fem-core --test plate_membrane -- --nocapture
cargo test -p fem-core --test shell_analytic --test shell_membrane --test shell3
```

### 6.3 实测数字（`cargo test ... --nocapture`）

| 基准 | 结果 | 容差 | 结论 |
|---|---|---|---|
| 可分解性 `K_shell(drilling=0) = K_plate + K_membrane` | 逐项 ≤ 1e-12 | 1e-12 | ✅ |
| 纯板面内均匀应变 → 内力 | ≤ 1e-12 相对力尺度 | 1e-12 | ✅ |
| 纯膜横向/转角位移 → 内力 | ≤ 1e-12 相对力尺度 | 1e-12 | ✅ |
| 膜常应变 patch 应变能 | **2.123076923e2 J**，解析同值，相对 **2.68e-16** | 1e-10 | ✅ |
| 纯板刚体平移/绕 x/y 转动 | 零内力 | 1e-8~1e-10 | ✅ |
| 纯膜面内刚体转动 | 零内力 | 1e-10 | ✅ |
| 纯板简支方板中心挠度（10×10，L=10 m，t=0.2 m，q=1000 N/m²） | **−2.779344184e-4 m**，解析 −2.77095e-4 m，相对 **3.03e-3（0.30%）** | 6% | ✅ |
| 纯板一阶频率（10×10） | **9.516540 Hz**，解析 9.597292 Hz，相对 **8.41e-3（0.84%）** | 3% | ✅ |
| 纯板不做零刚度处理 | 求解返回 `SingularMatrix("稀疏 LU 分解失败：sparse solver error: Singular")` | 必须报错 | ✅（反证：P4 必须自动约束） |
| 倾斜板/膜的对角 vs 秩 | 倾斜板 diag 全非零、det = 0；倾斜膜 diag 全非零、det/scale³ ≈ 3.5e-17 | 1e-12 | ✅（反证：零对角判定对倾斜面无效） |

所有 10 条测试通过（`10 passed; 0 failed`）。既有 `shell3`（12）、
`shell_analytic`（4）、`shell_corotational`（7）、`shell_membrane`（12）、
`shell_pressure`（9）全部通过；没有改 `shell4` 默认路径的求和顺序
（`Shell` 行为仍按膜 → 弯 → 剪 → 钻孔的原顺序），但**逐位基线对比**
（`to_bits`）仍列为 V1 验收项，不能只靠「测试通过」代替。

### 6.4 原型没有做的事（诚实清单）

- **没有**实现零刚度自动约束：纯板/纯膜测试靠**显式约束** u/v/θz 模拟；
  生产实现必须由内核承担，否则纯板/纯膜不可用；
- **没有**实现轴对齐校验：原型允许任意朝向的单元（只做刚度构成验证）；
  生产 P4.1 必须在派生/IR 层拒绝倾斜面，不能等到求解；
- **没有**支持倾斜面：原型只是用倾斜面**证明**零对角方案不够，不是交付；
- **没有**改 wasm：`addPlate4`/`addMembrane4` 不存在；
- **没有**改 BiO IR/派生/适配；
- **没有**实现温度/面荷载按行为拒绝；原型只验证刚度构成；
- **没有**共旋板/膜；P4.2；
- **没有**做网格收敛比值、悬臂板条（可作为 V1 验收补齐；公式与容差已在
  ADR §4 给出）。

---

## 7. 实施计划与工作量

| 阶段 | 内容 | 文件/测试点 | 出口 |
|---|---|---|---|
| K1 | `ShellBehavior` + 纯板/纯膜刚度 + **轴对齐校验** + **零对角自动约束** | `shell4.rs`；`analysis.rs`；`tests/plate_membrane.rs`；`shell_analytic` 回归 | 基准 1–11、17–18 |
| K2 | 荷载/温度按行为拒绝 + 诊断 | `equivalent_load_global` / `thermal_load_global`；`INVALID_MODEL` 文案 | 基准 13–16 |
| W1 | wasm 导出 `addPlate4`/`addMembrane4` | `fem-wasm/src/lib.rs`；重建 `pkg` | JS 冒烟 |
| B1 | IR 两个 `ElementTypeSpec` + 校验 | `element-types.ts`；`validate.ts`；`document.ts` | IR 拒绝非法荷载 |
| B2 | 派生映射 + 删除 fail-closed | `derive.ts`；`derive.test.ts` | 派生成功 |
| B3 | 适配层构造 + 路径门禁 | `solver.ts`；`solver.test.ts` / 集成测试 | 线性/模态可解 |
| U1 | 解锁 UI/文档 | `struct-data-inventory.md`；快照文案 | 用户可选 |
| V1 | 验收基准 1–18 + 两仓对拍 | femrs + BiO | 审计 pass |

**P4.2（另立任务）**：倾斜面方向约束（node axes 或 MPC，含支座/荷载投影）；
共旋板/膜；膜的张拉几何刚度与找形；板的大位移；屈曲。倾斜面与非线性
各自独立评估，不塞进 P4.1。

**估算**：9–16 人日（不含 P4.2；倾斜面/非线性另计 5–8 人日），含评审约
2–3 周。最大不确定性是 K1 的自动约束（涉及所有求解路径的约束构造），
不是刚度公式。

---

## 8. 验证清单（下一步实现必须全部通过）

1. `shell_analytic` / `shell_membrane` / `shell3` 全部既有测试通过，且
   `shell4` 默认行为的结果与基线**逐位一致**（用 `to_bits` 对比 K/位移/反力）；
2. 基准 1–18（ADR §4）在 femrs 与 BiO 适配层各跑一遍；
3. BiO：`surface.behavior='plate'|'membrane'` 的文档能派生、能算；面荷载/
   温度非法组合在**派生/IR 校验**就报错，不到内核；
4. 纯板/纯膜模型的所有零刚度自由度要么被自动约束（有标注），要么因荷载
   报错；不存在「静默 1e12 伪解」；倾斜面在派生/IR 层报
   `inclined-surface-requires-p4-2`，不进入求解；
5. 不改变 `none`（只导荷）与 `shell` 的现有结果；
6. `docs/struct-data-inventory.md` 的状态从 P1 fail-closed 更新为已接通。

---

## 9. 风险与遗留

| 风险 | 影响 | 缓解 |
|---|---|---|
| **P4.1 只支持轴对齐面** | 中高（能力边界） | 显著写进 ADR/UI；倾斜面 fail-closed；P4.2 另排；不能假装支持 |
| 零刚度自动约束改变既有模型 | 中高 | 只对 plate/membrane 的 suppressed 声明生效；有荷载必须报错；shell 路径不变；回归逐位对拍 |
| 纯板/纯膜模型「看起来能算」但边界不真实 | 中 | 结果输出 auto-constrained 清单；错误文案点名节点/分量/荷载 |
| P4.1 无几何非线性 | 中 | 张拉膜/大位移板显式拒绝；P4.2 单独排期 |
| 纯板不能做屈曲、纯膜不能做横向失稳 | 低（物理事实） | UI/文档写明；入口拒绝，不返回零特征值 |
| 温度语义与用户预期不符 | 中 | 非法分量显式拒绝；错误文案说明「板无膜刚度/膜无弯曲」 |
| 适配层把 plate/membrane 静默映射成 shell4 | 高（静默错） | 类型白名单；遇到未知/不支持类型显式失败 |
| 原型未接 wasm/bio，数字只证明单元级 | 低 | 明确标注「单元级原型」；V1 再端到端 |

---

## 10. 需要 CTO 决策的分叉

1. **单元身份**：IR 独立 `plate4`/`membrane4`（推荐）还是 `shell4`+behavior 字段？
2. **P4.1 范围**：接受「只支持轴对齐面」（推荐，可立即交付），还是要求
   P4.1 就支持倾斜面？后者需先定 node axes/MPC 方案，+5–8 人日且牵动
   支座/荷载投影。
3. **零刚度自由度**：自动约束（推荐）还是强制用户显式支座？后者 P4 不可用。
4. **钻孔刚度**：纯板/纯膜是否保留人工 θz？推荐不保留。
5. **非线性范围**：P4.1 只做线性是否可接受？若现在就要张拉膜，P4.2 需一起排期。
6. **温度语义**：非法分量显式拒绝（推荐）还是接受但无效果？

---

## 11. 关联

- [ADR-0029：纯板与纯膜单元](../../adr/0029-plate-membrane-elements.md)
- femrs 原型分支：`feat-p4-plate-membrane`（worktree
  `/home/zhuoju36/software-automation/fem-wt/p4-audit`，提交 `66d6db0`，不合并）
- 既有：ADR-0017（IR/派生）、ADR-0021 §5.2（壳局部系）、ADR-0025（Shell3）
- `docs/struct-data-inventory.md` 构件种类/单元类型现状
