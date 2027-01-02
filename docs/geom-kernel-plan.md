# 几何内核（NURBS/B-Rep/网格）开发计划（ADR-0060）

目标：**自研 Rust 几何内核 `geom-rs`，覆盖全部 NURBS 三维几何的存储、求值、
编辑、网格与高级运算**；高级算子先由 OCCT sidecar 提供，逐步净室替换；
主仓保持 MIT OR Apache-2.0，`geom-rs` 同许可，OCCT 仅进程隔离。

## 0. 实施状态（2026-12-06）

已完成 **M0–M4**（geom-rs 本地提交；详见 `geom-rs/docs/m4-summary.md`）：

- M0 数据模型/序列化/3dm 映射；M1 3dm 导入零重建/写回（206 MiB 30,552 Brep 14.6s）；
- M2 NURBS 求值/三角化；M3 LOD/磁盘缓存/bbox 合批；M3.5 水密（geom 自检 20/20）；
- M4.0 C-S + 曲线编辑；M4.1 trim/untrim/孔；M4.2 extrude/revolve/loft；
  M4.3 解析 S-S + 平面体布尔；M4.4 sweep/rail/圆角/倒角/抽壳；
- 20 例对拍：geom 自检 20/20、对 OCCT 17/20（3 例 OCCT 自身失败），
  闭合体体积 1e-6~2e-5，解析体积回归 1e-12；
- **bio 产品尚未接线**（仍用 OCCT 做实体），下一步 `GeomKernel` API + 命令接入；
  M5 包括 NURBS S-S/布尔、变半径圆角、一般抽壳。

## 1. 定位

| 项 | 内容 |
|---|---|
| 交付形态 | 独立仓库 `geom-rs`（与 fem-rs 同构）：crate + sidecar + 可选 wasm |
| 许可 | MIT OR Apache-2.0（净室）；不复制 OCCT 源码 |
| 使用方 | bio 桌面端（主）、网页演示（可选 wasm） |
| 与 OCCT 关系 | 过渡期高级算子后端；自研算子逐项替换，OCCT 永久兜底 |
| 与 fem-rs 关系 | 同工程约定：独立版本、`cargo test`、NDJSON sidecar、bench |

**非目标**：2D 制图、渲染器、FEM/结构分析、UI；3dm 二进制 IO 仍由 C++ sidecar。

## 2. 目标功能清单

优先级：**P0** = 可用内核必需；**P1** = 生产编辑必需；**P2** = 高级能力；
**P3** = 长期/可选。

### 2.1 `geom-core`：基础（P0）
- 向量/点/变换/平面/包围盒/射线；曲线曲面参数化；
- 容差模型（建模容差、缝合容差、比较容差）；
- 序列化：中性 JSON（默认）+ 二进制（大对象，P1）；
- 版本化 schema、向后兼容读取；
- 错误模型（可读错误码 + 上下文）、取消/进度回调。

### 2.2 `geom-nurbs`：NURBS 曲线/曲面

**曲线（P0/P1）**
- 求值/一阶/二阶导数；
- 节点插入/删除、升阶/降阶、分裂/合并；
- 裁剪/延伸/反向、闭合/周期；
- 最近点、点投影、曲线-曲线求交；
- 弧长、曲率/挠率、等距点采样；
- 2D/3D 偏移（基础 P1，复杂 P2）；
- 自适应折线化（P0）。

**曲面（P1）**
- 求值/偏导/法向；
- 等参曲线、u/v 分裂、重建；
- 修剪环（trim loops）表示与编辑；
- 点/曲线投影、最近点；
- 曲面-曲面求交（P1/P2，净室）；
- 面积/形心/惯性矩；
- 周期/接缝处理、延伸、untrim；
- 自适应三角化（P0，归 `geom-mesh`）；
- 偏移曲面（P2）、重建/拟合（P2）。

### 2.3 `geom-brep`：B-Rep（P0 存储，P1 编辑，P2 高级）
- ON_Brep 兼容模型：surfaces/curves/vertices/edges/loops/trims/faces；
- 校验：索引、容差、环闭合、trim 连续、面朝向、闭合/实体标志；
- 从曲面+trim 构建、缝合（sew，P1）、拆分/合并；
- trim/untrim、explode、join/split；
- 质量属性（体积/面积/形心/惯性矩）；
- 三角化入口（调用 `geom-mesh`）；
- 3dm 中性结构映射（P0）。

### 2.4 `geom-mesh`：网格（P0/P1）
- NURBS 自适应三角化（弦高/角度/曲率）、周期面/接缝/退化；
- 质量检查：洞、翻转、自交、法向一致；
- LOD、法向/UV、网格简化（P2）；
- 网格-B-Rep 距离/投影（P2）；
- 网格布尔（P3，可选；优先精确 B-Rep）。

### 2.5 `geom-ops`：编辑（P1）
- 变换（移动/旋转/缩放/镜像/阵列）；
- 控制点/节点/权重编辑；
- 曲线/曲面 trim、延伸、join/split、explode；
- 2D/3D 偏移（基础）；
- 子对象（面/边/点）选择与编辑；
- 撤销/重做友好的不可变数据。

### 2.6 `geom-adv`：高级算子（P2，净室；先 OCCT）
- 布尔：平面/解析曲面（P2 一期）→ NURBS-NURBS（P3）；
- 倒角/圆角（P3）；
- 偏置实体/加厚/抽壳（P3）；
- 扫掠/放样/旋转/拉伸（P2/P3）；
- 缝合/修复/简化（P2）；
- 每个算子：OCCT 后端 + Native 灰度 + 回退。

### 2.7 查询与分析（P1）
- 包围盒、距离、最近点、投影；
- 质量属性（面积/体积/形心/惯性矩）；
- 有效性/自交/干涉检查；
- 曲线/曲面交点、切线/法向查询；
- 与 OCCT 差分对拍。

### 2.8 内核 API / 服务（P1）
- 算子注册与能力协商（`capabilities`）；
- 算子级 backend（`native`/`occt`）+ 失败/超时回退；
- 容差策略、错误码、进度/取消；
- 流式 sidecar（NDJSON）、批量操作；
- wasm 绑定（可选）。

### 2.9 IO / 交换
- 中性 JSON/二进制（P0）；
- 3dm：C++ sidecar 读写，Rust 只映射中性结构（P0）；
- STEP/IGES：过渡期走 OCCT（P2）；自研延后（P3）；
- DXF：2D 归制图工作台，不在本内核（非目标）。

### 2.10 测试 / 基准（全程）
- 黄金模型库（曲线/曲面/B-Rep/网格）；
- 与 OCCT 差分测试（几何/拓扑/质量属性/网格误差）；
- 退化用例库（共面、相切、重合边、薄壁、开壳、非流形、容差冲突）；
- 属性测试/fuzz；性能基准（导入/求值/求交/布尔/三角化）。

## 3. 架构

```
bio (TS) ── GeomKernel API ──┬─ geom-sidecar (Rust) ── geom-rs crates
                             └─ occt-sidecar (LGPL, 进程隔离)
3dm C++ sidecar ── 中性 JSON ── geom-core（存储/求值）
```

- 文档 v9 存中性几何（NURBS 曲线/曲面、B-Rep、mesh）；
- 3dm 导入：C++ sidecar → 中性 JSON → 文档，**零重建**；
- 导出：文档 → 中性 JSON → C++ sidecar → 3dm；
- 高级编辑：`geom-kernel` 路由到 Native/OCCT。

## 4. 仓库布局

```
geom-rs/
  crates/
    geom-core/    # 数学、容差、序列化、错误
    geom-nurbs/   # 曲线/曲面求值、求交、投影、偏移
    geom-brep/    # B-Rep 数据模型/校验/构建
    geom-mesh/    # 三角化、LOD、网格运算
    geom-ops/     # 基础编辑
    geom-adv/     # 高级算子（净室）
    geom-kernel/  # 算子注册/backend/回退
    geom-sidecar/ # 原生 sidecar
    geom-wasm/    # 可选
  tests/          # 黄金模型/回归/退化
  bench/
```

主仓：新增 `packages/bio-geom`（TS 类型/校验/映射）；扩展 `bio-solid` 的
`GeomKernel` 契约；文档 v9；UI 改走内核 API。

## 5. 里程碑与开发计划

| 里程碑 | 周期（单人等效） | 交付 | 验收 |
|---|---|---|---|
| **M0 脚手架** | 1–2 周 | `geom-rs` workspace、`geom-core` 类型/校验/序列化、CI/bench；3dm 单 Brep → 中性 JSON → 回写原型；文档 v9 草案 | 单 Brep round-trip 几何/拓扑一致 |
| **M1 存储迁移** | 4–6 周 | 文档 v9（`nurbs-curve`/`nurbs-surface`/`brep`/`mesh`）；3dm 导入零重建、导出 3dm；显示（文件 mesh/占位/OCCT 兜底）；旧 `polysurface` 迁移 | 206 MiB 全 Brep ≤10 s；1.73 GiB ≤45 s；50 模型 round-trip |
| **M2 NURBS+网格+基础编辑** | 6–8 周 | `geom-nurbs` 求值/导数/分裂/裁剪/投影/曲线求交；`geom-mesh` 三角化；`geom-ops` 变换/控制点/trim/join/split；UI 接入 | 1,000 Brep 三角化 <2 s；无洞/翻转；基础编辑 <50 ms |
| **M3 内核抽象+曲面能力** | 4–6 周 | `geom-kernel`（算子/backend/回退）、`geom-sidecar`；曲面求交/投影/质量属性；差分测试框架 | 高级算子可切 Native/OCCT；差分在容差内；回退可用 |
| **M4 净室高级算子一期** | 8–12 周 | 平面/解析曲面布尔、trim/求交、基础倒角；退化用例 ≥500 | 回归通过率 ≥99%，失败可解释；灰度切换 |
| **M5 净室高级算子二期** | 6–12 个月（长期） | NURBS-NURBS 布尔、圆角/倒角、偏置/抽壳、扫掠/放样 | 分级灰度；OCCT 永久兜底 |
| **M6 可选** | — | 网格布尔、STEP 自研、wasm 完善 | 按需 |

依赖：M0 → M1 → M2 → M3；M4 依赖 M3；M5 依赖 M4。M2 可与 M1 后半并行
（数据模型稳定后）。

## 6. 验收指标

| 类别 | 指标 |
|---|---|
| 导入 | 206 MiB 3dm 全 Brep ≤10 s；1.73 GiB ≤45 s（零 OCCT 重建） |
| 存储 | 中性结构可回写 3dm；round-trip 几何/拓扑/属性一致 |
| 三角化 | 1,000 Brep <2 s；洞/翻转/自交 0；法向一致 |
| 求值/求交 | NURBS 求值/导数与解析/OCCT 对拍 <1e-9 相对；求交鲁棒性用例通过 |
| 基础编辑 | 6,700 对象文档 <50 ms |
| 质量属性 | 面积/体积/惯性矩 vs OCCT <1e-6 相对 |
| 高级算子 | OCCT 行为不变；Native 差分在容差内；回退可用 |
| 性能 | sidecar 流式；单算子 <100 ms（中等复杂度） |

## 7. 许可与净室

- 主仓 / `geom-rs`：MIT OR Apache-2.0；
- OCCT：LGPL-2.1+例外，仅独立进程；不复制源码进 `geom-rs`；
- 净室：实现者不读 OCCT 源码；以论文/标准/黑盒行为基线为规范；
- 保留设计来源记录与回归基线。

## 8. 风险与对策

| 风险 | 对策 |
|---|---|
| NURBS 求交/布尔鲁棒性 | 退化用例库 + 差分 + OCCT 兜底；分阶段灰度 |
| 中性 JSON 体积/性能 | 二进制编码、分块、流式 |
| 三角化质量 | 黄金模型 + 误差指标 + OCCT 对照 |
| 双内核容差/拓扑差异 | 统一容差策略 + 规范化 + 差分测试 |
| 文档 v9 迁移 | 一次性迁移工具 + 夹具重生成 + 显式版本 |
| 长期投入 | M4/M5 按算子验收，不做大爆炸切换 |

## 9. 下一步（M0）

1. 建 `/home/zhuoju36/software-automation/geom-rs` 骨架（crate/CI/许可）；
2. `geom-core` 数据结构 + 校验 + JSON；
3. 3dm 单 Brep → 中性 JSON → 回写原型；
4. 主仓 `bio-geom` 类型 + 文档 v9 草案；
5. M0 验收后进入 M1。
