# P287：统一的四边形质量标准（建模容差略严于派生 / 求解）

> **历史记录（v6 口径）**：本文的"3 / 4 个角点"是 v6 的 `corners` 形状；v7 起对应
> `members[].joints`（ADR-0056），几何质量判据不变。保留为交付记录。

> 范围：结构面构件（`kind:'surface'`，3 / 4 个角点）的**几何质量判定**——平面度与病态几何。
> 不涉及：曲面壳 / 曲壳、体块、网格编辑，也不改 femrs 内核。

## 1. 问题

同一块四角面在四层各有一份平面度判据，其中三份的**量纲不同**：

| 层 | 旧判据 | 后果 |
|---|---|---|
| 编辑入口（`examples/bio-demo-web/src/struct-edit.ts`） | 离面距离 `max(1e-6, 1e-6·√(2A))` m | 1 m 板上放过 ~1e-6 m 的翘曲 |
| 文档校验（`validate-document.ts`） | 同一个离面距离 | 与派生 / 内核不是同一个量 |
| 派生（`derive.ts`） | `\|e1·e3\| ≤ 1e-9` | 与建模差三四个数量级 |
| femrs 内核（`shell4.rs`） | `\|e1·e3\| ≤ 1e-9` | 求解时才报 `INCLINED_SURFACE_NOT_SUPPORTED` |

离面距离与方向余弦在**同一块面**上不是同一个数，还会随板尺寸缩放。于是出现
"创建能过、求解才炸"：建模层收下了一块面，派生 / 内核却拒绝。

## 2. 决策：一个模块、两个阈值

单一实现：`packages/bio-struct-analysis/src/surface-quality.ts`
（`bio-struct-model/src/surface-quality.ts` 只把同一组名字从模型包透出，不复制实现；
实现放在契约层是因为 `bio-struct-analysis` 不能反向依赖 `bio-struct-model`）。

判据与 femrs `shell4.rs` 的 `local_frame` / `p4_geometry` **逐式一致**：

```text
e1 = normalize(p2 − p1)
e3 = normalize((p3 − p1) × (p4 − p2))
平面度 = |e1 · e3|          // 无量纲方向余弦
可读距离 = |e1·e3| × |p2 − p1|   // 1→2 边端点相对 e3 定义平面的离面距离（m），只用于文案
```

| 常量 | 值 | 用在哪 |
|---|---|---|
| `SURFACE_MODELING_PLANARITY_TOLERANCE` | **5e-10** | 创建 / 更新（编辑入口 fail-closed） |
| `SURFACE_SOLVER_PLANARITY_TOLERANCE` | **1e-9** | 派生、IR 校验、femrs 内核（`AXIS_ALIGN_TOL`） |
| `SURFACE_SHELL_WARNING_PLANARITY_TOLERANCE` | **1e-9** | 文档校验里完整壳的 warning（与派生同口径） |

判据是 `>`：**恰好等于阈值视为通过**（与内核一致）。

### 分层行为

| `\|e1·e3\|` | 创建 / 更新 | 文档校验 | 派生 | IR 校验 | 内核 |
|---|---|---|---|---|---|
| ≤ 5e-10 | 通过 | 干净 | 通过 | 通过 | 通过 |
| (5e-10, 1e-9] | **拒绝** | 纯板膜 warning；壳干净 | 通过 | 通过 | 通过 |
| > 1e-9 | 拒绝 | 纯板膜 **error**；壳 warning | 纯板膜 **拒绝**；壳通过 | 纯板膜 **拒绝**；壳通过 | 纯板膜 **拒绝**；壳通过 |

- **一方向不变式**：建模接受 ⇒ 派生接受 ⇒ 内核接受（5e-10 < 1e-9）。
- **完整壳仍允许投影**：`shell4` 不受平面度 gate 约束，文档校验只 warning，
  既有导入的合法翘曲壳仍可打开 / 求解。
- **`plate` / `membrane` 仍拒绝**：文档校验 error、派生 `surface-warped-unsupported`、
  内核 `INCLINED_SURFACE_NOT_SUPPORTED`；它们不做翘曲投影。
- 文档校验对纯板膜在 `(5e-10, 1e-9]` 给 warning：既有模型仍在求解容差内、可打开可算，
  但新建 / 改角点会被编辑入口拒绝——同一标准，用户看得见。

## 3. 病态几何（同一模块判定）

| 类别 | 判据（默认值） | 级别 | 理由 |
|---|---|---|---|
| 重复点 | 任意两点 `nodeKey` 在 `NODE_SNAP_TOLERANCE`（1e-6 m）内相同 | error | 派生会合并成同一结点 / 零长度边 |
| 零面积 / 共线 | `2×面积 ≤ 1e-12 × 最长边²`（相对阈值） | error | Jacobian 为零，内核必然拒绝 |
| 自交（蝴蝶结） | 投影到稳健法向主平面，非相邻边相交 | error | Q4 面积 / 法向互相抵消，刚度不可解释 |
| 极端内角 | 相邻边夹角 < 1° 或 > 179° | **warning** | Q4 映射条件数差；不拒绝合法窄条面板 |
| 极端边长比 | 最长边 / 最短边 > 1e4 | **warning** | 刚度矩阵条件数差；建议拆块 |

阈值选择原则：**只让真正退化的几何致命**，提示级阈值取远大于常见墙 / 板条的量级
（几米 × 0.2 m 的边长比约 15），避免无故拒绝既有合法模型。测试夹具已先审计：
现有 `corners` 夹具都是矩形 / 墙 / 板条，没有触发提示级告警。

## 4. 调用方（不再各写一份）

| 文件 | 用法 |
|---|---|
| `examples/bio-demo-web/src/struct-edit.ts` | `inspectSurface` + 5e-10：error 病态与超建模容差 → fail-closed；warning 交给写入后的文档校验 |
| `packages/bio-struct-analysis/src/validate-document.ts` | `inspectSurface`：病态按 error / warning；纯板膜超 1e-9 error、超 5e-10 warning；壳超 1e-9 warning |
| `packages/bio-struct-analysis/src/validate.ts`（IR） | `inspectSurface`：零面积 / 自交 / 翘曲（1e-9）；重复点不在 IR 层判 |
| `packages/bio-struct-model/src/derive.ts` | `inspectSurface`：error 病态 → 派生失败；纯板膜超 1e-9 → `surface-warped-unsupported` |

旧代码里的 `max(1e-6, 1e-6·√(2A))` 离面距离判据与三份各自的 `1e-9` 复制已删除。

## 5. 边界测试（同一组角度）

1 m 方板只把第 4 个角点抬起 `h`：`|e1·e3| = h/2`（h ≪ 1 时 `√(4+2h²)` 舍入到 2）。
取 `h = 8e-10 / 1.2e-9 / 2.2e-9` 得到 **4e-10 / 6e-10 / 1.1e-9**：

| 测试位置 | 覆盖 |
|---|---|
| `packages/bio-struct-analysis/src/surface-quality.test.ts` | 判据 / 换算 / 病态阈值；文档校验 + IR 校验边界 |
| `packages/bio-struct-model/src/surface-quality.test.ts` | 派生边界（含恰好 1e-9 通过、建模容差内全采样通过、壳仍投影） |
| `examples/bio-demo-web/src/struct-edit.test.ts` | 创建 / 更新边界（4e-10 过、6e-10 / 1.1e-9 拒、update 零写入） |
| `packages/bio-struct-solver-femrs/src/surface-planarity.integration.test.ts` | **真机内核**直接调 wasm：4e-10 / 6e-10 / 1e-9 通过、1.1e-9 报 `INCLINED_SURFACE_NOT_SUPPORTED`；壳 0.5 m 翘曲仍求解 |

`4e-10` 四层全过；`6e-10` 只在建模层被拒（校验 warning、派生 / 内核仍过）；
`1.1e-9` 纯板膜在文档校验 / 派生 / 内核一致拒绝，壳只 warning 且可求解。

## 6. fem-rs 是否改动

**没有。** 内核 `shell4.rs` 的纯板 / 纯膜平面度阈值本来就是 `1e-9`
（`AXIS_ALIGN_TOL`），本次派生 / IR 阈值与它对齐；建模 5e-10 是平台侧新增的、
更严的一层。改 fem-rs 会把"建模略严"变成"求解也严"，并与既有内核测试 / 产物版本
脱节，不在本次范围。内核集成测试只**读取**现有 wasm 产物验证边界，不改它。

## 7. 复现

```bash
pnpm run build
node --test packages/bio-struct-analysis/src/surface-quality.test.ts \
  packages/bio-struct-model/src/surface-quality.test.ts \
  packages/bio-struct-solver-femrs/src/surface-planarity.integration.test.ts \
  examples/bio-demo-web/src/struct-edit.test.ts
pnpm test
pnpm run typecheck
pnpm run check:styles
node docs/ui-mockups/real/p282-acceptance.mjs   # 面构件编辑入口回归
node docs/ui-mockups/real/p273-acceptance.mjs
node docs/ui-mockups/real/p235-acceptance.mjs
```

实测结果（本分支 `fix-quad-quality`）：

| 命令 | 结果 |
|---|---|
| `pnpm run build`（`tsc -b`） | 0 |
| `pnpm test` | 1512 例：1502 通过 / 0 失败 / 10 跳过 |
| `pnpm run typecheck` | 0（含品牌 / 用语 / tsconfig / 原生打包 / 样式 token 检查） |
| `pnpm run check:styles` | 新增违规 0 |
| `p282`（面构件绘制 + 编辑入口） | **86/86**，0 pageerror / 0 非预期 console error |
| `p273` | **90/90** |
| `p235` | **72/72** |
