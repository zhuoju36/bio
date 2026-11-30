# P5.1 实体单元验收证据

- 日期：2026-11-27
- 分支：`bio` `feat-p5-bio`
- 内核：`femrs` main `1ea5de7`（含 tet4 Jacobian 修复），wasm：`crates/fem-wasm/pkg/femrs.js`
- 契约：[ADR-0030](../adr/0030-solid-elements.md)

## 1. 复现命令

```bash
# 物理解析
cd /home/zhuoju36/software-automation/bio
pnpm run build

# 单包测试（本轮：analysis 888 / model 557 / solver 413）
node --test packages/bio-struct-analysis/src/*.test.ts
node --test packages/bio-struct-model/src/*.test.ts
node --test packages/bio-struct-solver-femrs/src/*.test.ts

# 与真实 wasm 的集成测试（本目录 solid-integration.txt）
node --test packages/bio-struct-solver-femrs/src/solid.integration.test.ts

# 全仓
pnpm test
pnpm run typecheck
pnpm run check:styles
```

集成测试通过 `FEMRS_MODULE` 或默认候选路径找到 wasm；找不到时**跳过**，
设了 `FEMRS_MODULE` 却不存在时直接失败（与既有 P4.x 集成测试同一约定）。

## 2. 数值证据（本机实际输出）

来源：`node --test packages/bio-struct-solver-femrs/src/solid.integration.test.ts`
（`solid-integration.txt`）。数值另用同一组模型在 wasm 上直接复算，记录如下。

| 用例 | 解析 / 基准 | 实测 | 误差 |
|---|---|---|---|
| hex8 单轴拉伸 patch，重心 σxx | 1000 Pa | 1000 Pa | 0（< 1e-9 要求） |
| hex8 patch 8 个 Gauss 点 σxx | 1000 Pa | 1000 Pa | < 1e-9 |
| hex8 patch 最大横向分量 | 0 | 3.41e-13 Pa | ≈ 0 |
| tet4 六面体剖分 patch（6 个非对角 Jacobian），σxx | 1000 Pa | 6 个单元均 1000 Pa | 最大 2.27e-16 相对 |
| tet4 patch 最大横向分量 | 0 | 1.71e-13 Pa | ≈ 0 |
| hex8 悬臂顶点平均挠度（16×4×4，L=4，1×1 截面，F=1000 N） | −1.342400e-6 m（Timoshenko） | −1.265627e-6 m | −5.72%（容差 6%） |
| hex8 悬臂一阶频率 | 50.961 Hz（Euler–Bernoulli） | 50.140 Hz | −1.61%（容差 3%） |
| 混合实体+框架：`autoConstrained` | 21（7 纯实体结点 × 3 转动） | 21，共结点 1 的 `rx/ry/rz` 不在其中 | 精确一致 |
| 纯实体 patch：`autoConstrained` | 24（8 结点 × 3 转动） | 24 | 精确一致 |
| 派生 → 求解端到端（体块 + 3 根支撑框架），ΣRz | 1000 N | 1000.0000000000422 N | 4.2e-14 相对 |
| 端到端实体应力 | > 0 | `maxVonMises = 5222.97 Pa` | — |

### 悬臂网格收敛（选择 16×4×4 的依据）

| 网格 | 顶点挠度相对误差（Timoshenko） | 一阶频率相对误差（Euler–Bernoulli） |
|---|---|---|
| 8×2×2 | 14.98% | +2.84% |
| 16×4×4 | 5.72% | −1.61% |

1×1 截面的全积分 hex8 在弯曲下偏刚（粗网格离散误差），趋势随网格加密收敛；
验收容差按 16×4×4 取 6% / 3%。

## 3. 内核缺陷回归（tet4 Jacobian 转置）

P5.1 内核合并（93719b4）后，用真 wasm 做 tet4 对拍发现：
`Tet4::b_matrix` 的 `j` 数组是"行=坐标、列=参数"布局，却按 Hex8 的
"行=参数方向、列=坐标"约定使用 `inv` 的行，等价于把 Jacobian 当成了转置。
轴对齐标准四面体的 `J` 是对角阵，转置无影响，因此内核原测试未暴露；
**任何旋转 / 畸变四面体**的应力与刚度都是错的。

实测（旧 wasm，畸变四面体 + 含剪切的线性位移场）：

```text
解析 σ = [211538460, 11538462, 26923077, 23076923, 23076923, 0] Pa
旧   σ = [177815380,  8953846, 32030769, 43769231, 19076923, 17661538] Pa
```

同期用剪切畸变 hex8 复算同一线性场，σ 与解析一致（hex8 的布局本来就是对的），
确认不是调用或测试几何的问题。

修复：`femrs` **1ea5de7**（`merge fix-p5-tet4-jacobian`）——把 `j` 改成与
Hex8/Tri3/Quad4 相同的行布局；新增
`tet4_skewed_patch_stress`、`tet4_rotated_geometry_matches_analytic_stress`
回归（旧代码 FAILED，修复后 < 1e-9），wasm 已重建。

BiO 侧回归：`solid.integration.test.ts` 的
`tet4 剪切畸变 patch（6 个非对角 Jacobian 的四面体）`——
6 个四面体的 `J` 都不是对角阵，换回旧 wasm 会失败。

## 4. 全仓验证（实跑）

```text
pnpm run build      → exit 0
pnpm test           → exit 0：src 2995 / test 289 / workbench 873 / demo 643，全 pass
pnpm run typecheck  → exit 0（含 wording / tsconfig / design-token self-test）
pnpm run check:styles → exit 0，新增违规 0
```

`pnpm test` 基线（main 3c46133）：src 2939 / test 289 / workbench 873 / demo 643。
本轮 src **+56**（analysis +26、model +14、solver +16），其余计数不变。

## 5. 原始日志

- [solid-integration.txt](solid-integration.txt)
- [package-tests.txt](package-tests.txt)
- [pnpm-test-summary.txt](pnpm-test-summary.txt)（完整输出约 0.5 MB，未入库）
- [typecheck.txt](typecheck.txt)
- [check-styles.txt](check-styles.txt)
