# P4-B 张拉膜（tension-only membrane）小算例

10×10 m 预张方膜，四边固定，12×12 四边形网格（144 个 `tension-membrane4` 单元）。
演示 **只拉 + 预张力 + 几何非线性**（不做规范验算、不做褶皱模型、不做正交异性 / 裁片 / 气承内压）。

## 怎么跑

```bash
# 1) 先构建各包 dist（仓库根目录）
pnpm -r --filter @building-in-one/bio-struct-analysis \
        --filter @building-in-one/bio-struct-model \
        --filter @building-in-one/bio-struct-solver-femrs run build
# 或一次性：./node_modules/.bin/tsc -b packages/bio-struct-analysis/tsconfig.json \
#   packages/bio-struct-model/tsconfig.json packages/bio-struct-solver-femrs/tsconfig.json

# 2) femrs 的 WASM 产物（在 fem-rs 仓库）
cd ../fem-rs/crates/fem-wasm
wasm-pack build --target nodejs --release --no-opt --out-dir pkg --out-name femrs

# 3) 运行（在 bio 仓库根目录；找不到产物时用 FEMRS_MODULE 指路径）
cd ../../../bio
node examples/tension-membrane/solve.ts
```

脚本打印的是**真内核**结果（`FemrsSolver` → `solveNonlinear` → 内核 `tension_membrane4`），
不是替身模块。运行后还会写出两份 **v10 文档**（已通过当前版本校验，可直接在应用里打开）：

- `tension-membrane-wind.v10.json`（风压 50 Pa）
- `tension-membrane-self-weight.v10.json`（自重）

只重新生成示例文档、不跑求解：

```bash
node examples/tension-membrane/solve.ts --docs-only
```

## 参数

| 参数 | 值 |
|---|---|
| 跨度 | 10 m × 10 m |
| 网格 | 12 × 12（144 个单元） |
| 膜材 E | 1000 MPa |
| 泊松比 ν | 0.3 |
| 厚度 t | 1 mm |
| 密度 ρ | 1200 kg/m³ |
| 预张应变 εx = εy | −0.01（负 = 预张，等双轴 1%） |
| 风压 q | 50 Pa（+Z） |

**等双轴预张（受约束）的单位宽度预张力**：

```text
N₀ = E·t·|ε|/(1−ν) = 1.0e9 × 1e-3 × 0.01 / 0.7 = 14285.7 N/m
```

## 实测数字

### 1) 风压 50 Pa

| 量 | 值 |
|---|---|
| 文档校验 | `validate.ok = true`（0 条问题） |
| 派生单元 | 144 × `tension-membrane4` |
| 非线性静力收敛 | 是 |
| 中心结点竖向位移 | **+25.917 mm** |
| Poisson 级数解 `∇²w = −q/N₀`（四边 w=0） | 25.785 mm（相对差 **0.51%**） |
| 中心单元膜力 | **Nx = 14266.0 N/m，Ny = 14266.0 N/m，Nxy = 51.6 N/m** |
| 松弛单元 | 0 / 144 |

### 2) 自重（非线性路径把 `ρ·t·A₀·g` 折算成结点力）

| 量 | 值 |
|---|---|
| 等效均布压力 `q = ρ·t·g` | 11.768 Pa |
| 中心结点竖向位移 | **−6.108 mm** |
| Poisson 级数解 | 6.069 mm（相对差 **0.65%**） |
| 中心单元膜力 | Nx = 14246.0 N/m，Ny = 14246.0 N/m |
| 松弛单元 | 0 / 144 |

> 非线性静力的内核入口没有重力项，适配层把张拉膜自重按 `ρ·t·A₀·g` 均分到 4 个结点
> （与索自重的折算同一路径）。

### 3) 纯压松弛（ε₀ = +0.002，自由膨胀被四边固定约束 ⇒ 机械应变为压）

| 量 | 值 |
|---|---|
| 文档校验 | `validate.ok = true` |
| 收敛（不奇异） | 是（松弛单元只剩退化刚度，不会让整体方程奇异） |
| 松弛单元 | **144 / 144** |
| 膜力 | **全部为 0（不产生压力、预张力消失）** |

## 口径与限制（必须与结果一起读）

- **元素级松弛，不是褶皱（wrinkle）模型**：判据是"每个 2×2 Gauss 点
  最大主应力 ≤ 0 时整块膜松弛"。双向拉压混合时受压方向**不会**单独卸掉
  （真实膜会起皱），因此膜力会偏高；结果里以 `slack` 标记暴露。
- **膜力是第二 Piola–Kirchhoff 应力合力**（TL 格式 `S·t`）：小应变（≤ 1%）下
  与 Cauchy 膜力相差 O(ε)（≤ 1%）。**不是** Cauchy 膜力。
- **只允许非线性静力**：线性 / 模态 / 屈曲 / P-Δ / 时程 / 弧长都显式拒绝
  （`tension-membrane-requires-nonlinear`），不按线弹膜凑合。
- **预张力符号与索一致**：负值 = 预张。界面输入的是**无应力应变**（无量纲），
  单位宽度预张力按 `N₀ = E·t·ε/(1−ν)`（等双轴）或 `E·t·ε/(1−ν²)`（单轴）换算。
- 结果只有面内 `Nx / Ny / Nxy` + `slack`，**不输出弯矩 / 剪力**（膜没有弯曲刚度）。
- 三角张拉膜未实现（内核只有四边形 TL 膜）；不做褶皱、正交异性织物、裁片、气承内压、规范验算。
