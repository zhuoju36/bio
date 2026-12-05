# 几何内核（NURBS/B-Rep/网格）开发计划（ADR-0060）

目标：**存储与编辑采用 OpenNURBS 兼容的中性几何表示（NURBS 曲线/曲面 +
B-Rep + 网格）**；高级编辑先由 OCCT sidecar 提供，逐步用净室自研的
`geom-rs` 替换；自研内核独立成库（与 fem-rs 同构）。主仓保持
MIT OR Apache-2.0。

## 1. 现状与目标

| 项 | 现状 | 目标 |
|---|---|---|
| 文档 B-Rep | `polysurface.brepBase64`（OCCT 二进制） | 中性 B-Rep（ON_Brep 语义）+ 可选 mesh |
| 3dm Brep 导入 | ON_Brep → JSON → OCCT 重建+缝合+三角化（0.26–0.59 s/个） | ON_Brep → 中性结构，**零重建** |
| 3dm 导出 | 无（仅曲线/曲面） | 中性结构 → ON_Brep → 3dm |
| 基础编辑 | 依赖 OCCT | `geom-rs` 自研 |
| 高级编辑 | OCCT | 先 OCCT，逐算子净室替换 |
| 许可 | 主仓 MIT/Apache + OCCT 进程隔离 | 不变；`geom-rs` MIT/Apache，不复制 OCCT 源码 |

性能基线（实测）：

- 206 MiB 3dm，Brep 关闭：导入 6.7 s；开 200 Brep 预算：90.7 s；
- 1.73 GiB 3dm：解析 37.5 s（曲线/挤出），107,440 Brep 全部跳过；
- Brep 转换 0.26–0.59 s/个；三角化精度 ×50 只多 ~1 s/20 个 → 结构重建+缝合为主因。

## 2. 仓库拆分

### `geom-rs`（新，MIT OR Apache-2.0）

```
geom-rs/
  crates/
    geom-core/    # 数学基础、曲线/曲面/变换、容差、序列化（JSON + 可选二进制）
    geom-nurbs/   # NURBS 求值/导数/求交/投影/最近点/延伸
    geom-brep/    # ON_Brep 兼容 B-Rep 数据模型 + 校验
    geom-mesh/    # 自适应 NURBS 三角化、LOD、网格运算、质量检查
    geom-ops/     # 编辑：控制点/trim/join/split/explode/offset(基础)
    geom-adv/     # 高级算子（净室；布尔/倒角/偏置/扫掠/放样，逐步）
    geom-kernel/  # 算子注册、backend 选择、容差、回退
    geom-sidecar/ # 原生 sidecar（NDJSON 协议）
    geom-wasm/    # 可选 wasm（网页演示）
  tests/          # 黄金模型、回归、退化用例
  bench/
```

- **3dm 二进制 IO 仍由 C++ `3dm-sidecar` 负责**；`geom-rs` 只消费/产出中性结构，
  避免重写 OpenNURBS 的 3dm 格式；
- 与 fem-rs 同一套工程约定：`cargo test`、NDJSON sidecar、wasm 可选、独立版本。

### 主仓新增/修改

- 新包 `packages/bio-geom`：中性几何（NURBS/曲线/曲面/B-Rep/网格）的 TS
  类型、校验、序列化、与 `bio-geo` 对象的映射；
- `bio-solid`：扩展 `SolidKernel` 契约（`BrepKernel` 能力 + 算子级 backend）；
- `bio-3dm-native`：Brep 记录直接产出中性结构，不再默认调 OCCT；
- 文档 v9：`polysurface` → `brep`；
- UI：solid 编辑命令走 `BrepKernel`，不再直接绑 OCCT。

## 3. 中性 B-Rep 结构（草案）

```ts
interface Brep {
  readonly id: string
  readonly kind: 'brep'
  readonly surfaces: BrepSurface[]   // NURBS / plane / cylinder / cone / sphere / torus
  readonly curves: BrepCurve[]       // line / arc / NURBS（2D pcurve 也可）
  readonly vertices: BrepVertex[]    // 3D 点 + 容差
  readonly edges: BrepEdge[]         // 端点、曲线索引、容差
  readonly loops: BrepLoop[]         // trim 组成，outer/inner
  readonly trims: BrepTrim[]         // 2D pcurve + 3D curve + 方向
  readonly faces: BrepFace[]         // surface、loops、朝向
  readonly tolerance: number
  readonly flags?: { closed?: boolean; solid?: boolean }
  readonly mesh?: { positions: number[]; indices: number[]; normals?: number[] }
  readonly bounds?: Bounds3
}
```

- 字段命名与 ON_Brep 语义一一对应，便于 C++ sidecar 直接映射；
- 校验：索引/容差/环闭合/trim 连续性/面朝向；
- 序列化：JSON（默认）+ 二进制（大对象后续）。

## 4. 里程碑

| 里程碑 | 内容 | 周期（单人等效） | 验收 |
|---|---|---|---|
| **M0 脚手架** | `geom-rs` workspace、`brep-core` 数据模型/校验、JSON 序列化；`bio-geom` 类型；ADR/计划 | **1–2 周** | 3dm 单 Brep → 中性 JSON → 3dm round-trip 几何/拓扑逐项一致；cargo test |
| **M1 存储迁移** | 文档 v9 `brep`；3dm 导入直接写中性结构（无 OCCT）；导出 3dm；显示用文件 mesh / OCCT 兜底；占位对象 | **3–5 周** | 206 MiB 全 Brep 导入 ≤10 s（转换 0）；1.73 GiB ≤45 s；50 个模型 round-trip 通过 |
| **M2 网格+基础编辑** | `brep-mesh` 自适应三角化；`brep-ops` transform/trim/join/split/explode；undo；UI 基础编辑 | **4–6 周** | 1,000 Brep 三角化 <2 s；无洞/翻转；基础编辑 <50 ms；黄金回归 |
| **M3 内核抽象** | `BrepKernel` 契约、算子级 backend/回退；`brep-sidecar`；与 OCCT 差分测试 | **2–4 周** | 高级算子默认 OCCT、可切 Native；差分结果在容差内；回退可用 |
| **M4 净室替换（一期）** | 平面/解析曲面布尔、trim/求交；退化用例库 ≥500 | **6–10 周** | 回归通过率 ≥99%，失败可解释；默认切换平面/解析布尔 |
| **M5 净室替换（二期）** | NURBS-NURBS 布尔、倒角/圆角/偏置 | **6–12 个月（长期）** | 分级灰度；OCCT 永久兜底 |

> M4/M5 是研究型投入，按里程碑验收，不做"大爆炸"切换。

## 5. 工作分解

### M0（1–2 周）
- 新建 `geom-rs` 仓库与 workspace、CI、README、许可；
- `brep-core`：结构体、索引校验、JSON 序列化/反序列化；
- 以 3dm-sidecar 现有 `--breps` JSON 为输入，写一个 Rust 读取器 + `brep-sidecar` 回写；
- 与 C++ 3dm-sidecar 对拍：读 1 个 Brep → Rust → 写回 → 3dm 重读，几何/拓扑一致；
- 主仓 `bio-geom` 类型 + 文档 v9 草案。

### M1（3–5 周）
- 文档 v9：`brep` 对象、校验、示例/夹具迁移；
- 3dm 导入：Brep → 中性结构直写；无 Brep 时行为不变；
- 3dm 导出：中性结构 → ON_Brep → 3dm；
- 显示：文件 mesh > OCCT 懒转 > 占位（bbox）；后台队列（视口优先级）；
- 旧 `polysurface` 迁移工具（OCCT → 中性结构，一次性）。

### M2（4–6 周）
- `brep-mesh`：NURBS 自适应三角化、周期面、trim、接缝、LOD；
- `brep-ops`：变换、控制点、trim 编辑、join/split、explode；
- UI：选择/编辑/撤销；与 `bio-geo` 增量更新结合（已有 P2/P3 场景增量）。

### M3（2–4 周）
- `BrepKernel` 契约：`validate/tessellate/transform/boolean/fillet/offset/sweep`；
- `backend: 'native'|'occt'`，算子级配置；失败/超时回退；
- 差分测试：同一输入两后端，比较体积/面积/拓扑/有效性/网格误差。

### M4/M5（长期）
- 净室流程：规范（论文/标准/黑盒基线）→ 实现 → 回归 → 灰度；
- 退化用例库：共面、相切、重合边、薄壁、开壳、非流形、容差冲突；
- 每个算子通过门槛才默认切换；OCCT 永久保留。

## 6. 验收与度量

| 指标 | 目标 |
|---|---|
| 3dm Brep 导入 | 无 OCCT 转换；206 MiB ≤10 s，1.73 GiB ≤45 s |
| 存储 | 中性结构 + 可选 mesh；文档可回写 3dm |
| 三角化 | 1,000 Brep <2 s；误差/洞/翻转有指标 |
| 基础编辑 | <50 ms（6,700 对象文档） |
| 高级算子 | OCCT 行为不变；Native 灰度后差分在容差内 |
| 许可 | 主仓/`geom-rs` MIT/Apache；OCCT 仅进程隔离 |

## 7. 风险与对策

| 风险 | 对策 |
|---|---|
| 中性 JSON 体积大/解析慢 | 大对象二进制编码（CBOR/postcard）；分块 |
| 三角化质量/性能 | 黄金模型 + 误差指标；OCCT 兜底 |
| 布尔自研周期不可控 | 分 M4/M5，按算子/曲面类型灰度，OCCT 永久兜底 |
| 双内核容差/拓扑不一致 | 统一容差策略 + 差分测试 + 规范化 |
| 文档 v9 迁移 | 一次性迁移工具 + 夹具重生成 + 打开时显式版本 |
| 许可污染 | 净室流程 + 代码审查 + 依赖清单（不复制 OCCT） |
| 3dm 格式回归 | 保留 C++ sidecar；golden round-trip |

## 8. 下一步（M0）

1. 建 `geom-rs` 仓库骨架（crate 划分、CI、许可）；
2. 抄录/定义中性 B-Rep schema（与 ON_Brep 字段对照表）；
3. 用 `3dm-sidecar --breps` 的 JSON 做第一个 round-trip 原型；
4. 主仓 `bio-geom` 类型与文档 v9 草案；
5. M0 验收后进入 M1。
