# ADR-0060：几何内核——NURBS/B-Rep 存储 + OCCT 过渡 + 净室自研

状态：已接受（2026-12-05，用户裁决：桌面端优先；存储用 OpenNURBS 兼容格式；
高级编辑先借 OCCT sidecar，逐步净室自研替换；自研内核像 fem-rs 一样单开库）
影响：结构文档 v9（NURBS 曲线/曲面/B-Rep/网格对象）、新仓库 `geom-rs`、
`bio-solid` 内核契约、3dm 导入/导出、三维编辑 UI、许可边界

## 背景

当前 3dm 的 Brep 导入路径是：3dm-sidecar（OpenNURBS）→ 精确曲面/trim JSON →
OCCT sidecar 重建 TopoDS + 缝合 + 三角化 → 文档 `polysurface`
（`brepBase64` = OCCT 二进制 + mesh + topology）。

实测问题：

- 单个 Brep 转换 0.26–0.59 s（含重建/缝合/三角化/每次 IPC）；
- 206 MiB 图纸开启 200 Brep 预算后导入 6.7 s → 90.7 s；
- 三角化精度提高 50 倍仅多 ~1 s / 20 个 Brep → **结构重建+缝合是主因，不是网格**；
- 文档里存的是 **OCCT 专有 B-Rep 二进制**，不是 OpenNURBS 兼容格式，无法直接回写 3dm；
- 高级编辑（布尔/倒角/偏置/扫掠）依赖 OCCT。

## 决策

### 1. 存储表示：OpenNURBS 兼容的中性几何（NURBS + B-Rep + 网格）

- 文档新增/统一 `nurbs-curve`、`nurbs-surface`、`brep`、`mesh` 对象，字段镜像
  OpenNURBS 语义（曲线/曲面/B-Rep/网格同为内核真值）：
  `surfaces[]`（NURBS/plane/cylinder/cone/sphere/torus）、`curves[]`（line/arc/NURBS）、
  `edges[]`、`vertices[]`、`loops[]`、`trims[]`、`faces[]`、容差、朝向/闭合标志；
- 可附带缓存 `mesh`（显示用）与 `bounds/area/valid`；
- **不再存 OCCT `brepBase64` 作为真值**；OCCT 结果在边界处转成中性结构；
- 3dm 导入：OpenNURBS → 中性结构，**零重建**；导出：中性结构 → OpenNURBS → 3dm；
- 中性结构是可版本化的 JSON（调试友好）；大对象可选二进制编码（后续优化）。

### 2. 编辑分层

| 层 | 实现 | 说明 |
|---|---|---|
| NURBS 曲线/曲面（求值、导数、求交、投影、延伸、控制点编辑） | `geom-rs` 自研 | 净室，MIT/Apache |
| 基础编辑（变换、控制点、trim 增删、join/split、explode） | `geom-rs` 自研 | 净室，MIT/Apache |
| 显示网格（tessellation） | `geom-rs` 自研（M2），OCCT 兜底 | 可量化、低风险 |
| 高级编辑（布尔/倒角/偏置/扫掠/放样） | 先 OCCT sidecar | 进程隔离，LGPL 边界清晰 |
| 高级编辑替代 | 净室自研，逐算子灰度 | 通过回归门槛才默认切换 |

### 3. 内核抽象

- 扩展 `bio-solid` 的 `SolidKernel` 契约：新增 `BrepKernel` 能力
  （存储/校验/网格/基础编辑/高级算子），算子级 `backend` 选择与回退；
- 后端：
  - `occt-sidecar`（现有，LGPL，进程隔离）；
  - `brep-sidecar`（新，MIT/Apache，Rust）；
  - 未来 `brep-wasm`（可选，网页演示）。
- 每个算子可配置 Native/OCCT；Native 失败/超时自动回退 OCCT。

### 4. 仓库拆分（像 fem-rs）

新仓库 `geom-rs`（MIT OR Apache-2.0），覆盖全部 NURBS 三维几何，workspace：

```
geom-rs/
  crates/
    geom-core/      # 数学基础、曲线/曲面/变换、容差、序列化（中性 JSON/二进制）
    geom-nurbs/     # NURBS 曲线/曲面：求值/导数/求交/投影/最近点/延伸
    geom-brep/      # ON_Brep 兼容 B-Rep 数据模型 + 校验
    geom-mesh/      # NURBS 自适应三角化、LOD、网格运算、质量检查
    geom-ops/       # 编辑：控制点/trim/join/split/explode/offset(基础)
    geom-adv/       # 高级算子（净室：布尔/倒角/圆角/偏置/扫掠/放样）
    geom-kernel/    # 算子注册、能力、backend、容差、回退
    geom-sidecar/   # 原生 sidecar（NDJSON/JSON 协议）
    geom-wasm/      # 可选 wasm 绑定
  tests/            # 黄金模型/回归/退化用例
  bench/
```

3dm 二进制 IO **仍由 C++ `3dm-sidecar` 负责**（OpenNURBS 成熟）；`geom-rs`
只消费/产出中性结构，避免在 Rust 里重写 3dm 格式。

### 5. 许可边界

- `bio` 主仓保持 MIT OR Apache-2.0；
- `geom-rs` MIT OR Apache-2.0（净室）；
- OCCT 仍以独立进程 sidecar 使用（LGPL-2.1+例外），**不复制 OCCT 源码进 geom-rs**；
- 高级算子净室：以论文/标准/黑盒行为基线为规范，读 OCCT 源码的人不写实现。

## 理由

1. 存储对齐 OpenNURBS 后，3dm 导入不再有"重建"这一步——直接消灭 0.59 s/Brep；
2. 中性结构可回写 3dm，文档不再绑定 OCCT 二进制；
3. OCCT 继续兜底高级编辑，风险可控；
4. 净室 + 宽松许可，保持项目 MIT/Apache 与未来商业化空间；
5. 独立 `geom-rs` 与 fem-rs 同构，便于并行开发、测试与发布；
6. 范围覆盖**全部 NURBS 三维编辑**（曲线/曲面/B-Rep/网格），而非只做 B-Rep；
   TS 侧的 NURBS 求交/投影/偏移等算法逐项迁入 Rust 内核。

## 被否方案

- **直接把 OCCT 代码移植进 MIT 主仓**：许可冲突，否；
- **文档继续存 OCCT `brepBase64`**：不可回写 3dm、绑定 OCCT，否；
- **自研全部（含布尔）一次到位**：周期/风险不可控，否（改为逐算子）；
- **Rust 重写 3dm 二进制 IO**：重复 OpenNURBS 工作，否（保留 C++ sidecar）。

## 后果

- 结构文档 v9：`polysurface` → `brep`（含中性 B-Rep + 可选 mesh）；v8 数据经
  OCCT 转中性结构一次性迁移（或按项目策略重生成）；
- 3dm 导入/导出口径变化，需黄金 round-trip 回归；
- 新增 `geom-rs` 仓库与 `bio-geom` 适配包（替代原计划的 `bio-brep`）；
- 高级编辑在 M3 前仍走 OCCT，行为不变。

## 关联

- [ADR-0004](0004-license-constraints.md)（许可红线）
- [ADR-0010](0010-dwg-as-exchange-layer.md)（交换层）
- [ADR-0059](0059-section-material-composition-v8.md)（v8 文档）
- [开发计划](../geom-kernel-plan.md)
