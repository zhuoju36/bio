# ADR-0038 三角面契约与面导入——`corners` 放宽为 3|4，新增 `shell3`，HATCH / 3DFACE / 闭合多段线成面

- 状态：**accepted（2026-11-27，P6.2 任务书）**
- 关联：ADR-0025（三角壳内核）、ADR-0029（纯板 / 纯膜 P4.1 只做四结点）、ADR-0031（DXF 导入 P6.1）、
  ADR-0028（`surface` 是几何维度不是角色）、ADR-0030（实体单元的能力边界写法）
- 影响包：`bio-draft`（图纸契约的三种面来源与真实 Z）、`bio-struct-analysis`（`SurfaceCorners`、`shell3`、校验）、
  `bio-struct-model`（派生）、`bio-struct-solver-femrs`（`addShell3` 映射）、
  `bio-struct-from-draft`（面导入 + 耳切）、`bio-plugin-struct-workbench`（对话框 / 属性 / 树 / 表）
- 后续：P4.2（三角板 / 膜）、P6.3（带洞区域、面网格编辑器、任意多边形单成员网格）
- 2026-12-29 修订：三角面 + `none`（只导荷）已按 [ADR-0090](0090-triangle-load-only.md)
  放开；本文中“三角面 `none` 显式 fail-closed”的表述只代表 P6.2 当时状态。

## 背景

P6.1 只把 `LINE` / `LWPOLYLINE` / `ARC` / `CIRCLE` 转成框架或连接；图纸里的**面**
（`HATCH` 填充、`3DFACE`、闭合多段线围出的区域）全部落到 `skipped`。而楼面、墙、
屋面这些结构上最需要的东西恰恰是面。

同时 draft-rs 的 `read_drawing`（draft-rs `4336225`）已经给出面来源所需的一切：
`hatch.loops`（边界环）、`face3d.points3d`（3/4 顶点）、`polyline.closed`、真实 Z、
`$INSUNITS`。内核侧也早已有 `addShell3(id, nodes[3], E, ν, t)`（ADR-0025 的 CST + DKT
三角壳）。缺的只是 BiO 自己的契约与派生路径。

本 ADR 固定三件事：**三角面在文档层怎么表达**、**它派生成什么、能干什么**、
**图纸面怎么变成它（以及什么情况必须拒绝）**。

## 决策

### D1 文档层：`corners` 是 3 **或** 4 个点

```ts
export type SurfaceCorners =
  | readonly [Point3, Point3, Point3]
  | readonly [Point3, Point3, Point3, Point3]
```

- 4 个 → 四角面：`shell4` / `plate4` / `membrane4`（P4.1 起的既有路径，**逐位不变**）；
- 3 个 → 三角面：`shell3`。

**锚点口径不新增规则**：`points[0] = corners[0]`、`points[last] = corners[2]`。
四角面的 `corners[2]` 是"对角角点"（P1 起的既有口径），三角面的 `corners[2]`
恰好是最后一点。因此**旧四角面文档的类型、序列化、校验、哈希全部不变**——
这是本 ADR 的硬约束（不是"顺手兼容一下"：改锚点规则会让所有已有的面文档
在没有任何提示的情况下把支座/结点荷载锚到另一个角点上）。

### D2 三角面只允许 `surface.behavior = 'shell'`

`plate` / `membrane` / `none` 在三角面上**显式 fail-closed**（文档校验、派生、
IR 校验三层，文案一致）：

| 行为 | 为什么三角面不行 | 替代 |
|---|---|---|
| `plate` / `membrane` | P4.1 的 `plate4` / `membrane4` 是**四结点**单元；三角板/膜归 P4.2 | 补成 4 个角点，或等 P4.2 |
| `none`（只导荷） | 45° 屈服线分配按**矩形四边**推导；三角面没有对应规则 | 补成 4 个角点 |

把三角面"补成"四角面会在背后改变面积与刚度，而且没有任何地方会报错，
所以宁可不支持也不猜。

### D3 新元素类型 `shell3`，能力边界按内核签名如实声明

内核入口 `addShell3(id, nodes[3], E, ν, t)` 与 `addShell4` 相比**少了三个参数**，
这不是"本期先省掉"，而是能力事实：

| 能力 | `shell4` | `shell3` | 后果 |
|---|---|---|---|
| 线性刚度（膜 + 弯曲） | ✅ | ✅ | 可求解 |
| 法向压力 | ✅ `pressure` 参数 | ❌ 没有参数 | 面荷载无传力路径 |
| 面内牵引 | ✅ `setShellMembraneLoad` | ❌ trait 默认 `NOT_IMPLEMENTED` | 膜荷载无入口 |
| 密度（自重 / 质量） | ✅ `density` 参数 | ❌ 没有参数 | **自重与模态质量恒为 0** |
| 温度 | ✅ | ❌ `NOT_IMPLEMENTED` | 温度无入口 |
| 几何刚度 `K_g`（屈曲 / P-Δ） | ✅ | ❌ `NOT_IMPLEMENTED` | 屈曲 / P-Δ 不可用 |
| 共旋（非线性 / 弧长） | ✅ 另一入口 | ❌ | 非线性不可用 |
| 端力 | 全局 24 分量 | 全局 **18** 分量 | 口径标 `global` |

因此 `ElementTypeSpec` 声明为：`nodeCount = 3`、`requiredProps = ['E','ν','thickness']`、
`loadComponents = 3`（分量**语义**与壳相同）、`supportedLoadComponents = []`
（一个入口都没有）。`density` **故意不进 props**：内核不收它，写进去就是
"我以为自重算过了"的假承诺。

**能力边界逐层拒绝**（三层同一套事实，见下）：

| 荷载 / 路径 | 派生（`derive.ts`） | IR 校验（`validate.ts`） | 适配层（`solver.ts`） |
|---|---|---|---|
| 面荷载 | `surface-load-triangle-unsupported`（给等效结点力 / 四角面两条替代） | `shell3-element-load-unsupported` | 检测到 q1/q2/q3 非零即抛 |
| 温度 | `temperature-triangle-unsupported` | `shell3-temperature-unsupported` | IR 校验先拦 |
| 初应变 | 通用文案（只对杆件） | `shell3-initial-strain-unsupported` | 同上 |
| 自重（`gravity ≠ 0`） | `shell3-self-weight-unsupported` | `shell3-gravity-unsupported` | `#buildGeometry` 再挡一次 |
| 非 `linear-static` 工况 | `surface-triangle-analysis-unsupported`（按**原始工况类型**判） | `shell3-case-type-unsupported` | `assertNoShell3ForPath` |
| 施工阶段自重 | 阶段新增单元含三角面即抛 | 阶段 IR 的工况类型被拒 | `solveStaged` 入口拒绝 |

**为什么"模态"也拒**：`shell3` 没有密度 ⇒ 质量恒为 0 ⇒ 频率偏高、振型正常——
这是**静默**错误（不像面荷载丢了会看到位移为零）。同理"自重"必须拒绝而不是
静默少算。折算成等效结点力是**调用方的显式工程判断**，与共旋单元 / P-Δ 的既有
立场一致，派生层不替用户做。

### D4 图纸 → 面：只认三种来源，几何前提全部显式校验

| 来源 | 规则 |
|---|---|
| 闭合多段线（`polyline` / `polyline3d`，`closed` 或首尾重合） | 3 点 → 三角面；4 点 → 四角面；n>4 → **耳切三角化** |
| `3DFACE`（`face3d`） | 3 点 → 三角面；4 点 → 四角面；其它点数 → `skipped` |
| `HATCH`（`hatch`） | **只取第一环**：3/4 点直接建面，n>4 三角化 |

拒绝条件（`skipped` + 可操作原因，不静默降级）：

- `HATCH` 多环（外环 + islands）→ `hatch-holes-unsupported`，**整图元跳过**
  （带洞区域归 P6.3）；不"只建外环"——那会让面积偏大且不报错；
- 自交 → `polygon-not-simple`（耳切结果会重叠，面积和大于原面积）；
- 不共面 → `polygon-non-planar`（1 µm 绝对容差）；
- 退化 / 零面积 / 吸附后顶点并光 → `polygon-degenerate`；
- 三角化自检失败（面积和 ≠ 原面积）→ `polygon-triangulation-failed`。

**几何前提只有一份**：`triangulate.ts` 的 `validatePlanarPolygon` 同时服务
"3/4 点直接建面"与"n>4 三角化"——否则会出现"四角面不查自交、三角化面查"
这种按顶点数分叉的口径，而自交四边形面积可能非零、派生会安静地建出一块扭曲的壳。

**为什么自己写耳切**：需求是"共面简单多边形 → 面积和守恒的三角形"，这是耳切的
教科书能力（O(n²)，导入场景几十个点）；引三维三角化依赖反而要处理孔洞语义，
而 P6.2 **明确不支持带洞区域**。前提校验比三角化本身更重要，所以它们都在这里。

### D5 真实 Z 与单位

- 图元有 `points3d` 时逐点用 z（`circle`/`arc` 用 `elevation`），再叠加图层规则的
  **`zOffset`**（P6.1 的必填绝对标高 `z` 改名为可选偏移，缺省 0）；
  旧字段 `z` **显式报错**（`dxf-layer-z-renamed`）：`z: 4` 到底是"4 m 标高"还是
  "偏移 4 m"说不清，声明式迁移一次比静默猜安全；
- `rules.units` 缺省时按 `$INSUNITS` 映射（1 in / 2 ft / 4 mm / 5 cm / 6 m）；
  **0（无单位）、未知枚举、不在五种里 → `dxf-units-required`**，要求用户显式选。
  单位错一次整张图差 1000 倍，而几何看起来完全正常。

### D6 面的角点与梁端共用同一套吸附

面角点和框架端点进**同一个端点池**、同一套确定性聚类：面"搭在梁上"必须真的落在
同一个分析结点上（派生按 `nodeKey` 合并）。吸附后轮廓顶点被并光时，
`polygon-degenerate` 点名"容差过大"，而不是建一块错面。

### D7 结果 / 应力输出按内核能力

`Shell3` 在 wasm 侧只暴露刚度 / 自重 / 质量（自重与质量因无 density 参数而恒为 0），
**没有** `solidStresses` 那样的应力恢复入口。因此：

- 位移 / 反力 / 端力（全局 18 分量）可用；
- 应力恢复（`stress.ts`）只认 frame3d 局部端力，三角壳进 `skipped` 并**说明原因**
  （"未支持该单元类型的应力恢复 … 不要用杆件的 12 元组公式硬套"）——不产出数值、
  不当成 0。

## 与 P4.2 / P6.3 的边界

| 能力 | 本期（P6.2） | 归谁 |
|---|---|---|
| 三角面（`shell3`）线性静力 + 结点荷载 | ✅ | 本 ADR |
| 三角板 / 三角膜（`plate3` / `membrane3`） | ❌ fail-closed | P4.2 |
| 带洞区域（HATCH islands / 内环） | ❌ 整图元跳过 | P6.3 |
| SPLINE 边界的精确离散 | ❌ 只用拟合点（draft-rs 的限制） | P6.3 |
| OCS→WCS（`$NORMAL ≠ (0,0,1)`） | ❌ 按 OCS 坐标导入并说明 | P6.3 |
| 任意多边形 = 单个多结点面单元 | ❌ 三角化 | P6.3（面网格编辑器） |
| 面网格编辑器（拖点 / 细分 / 重划） | ❌ 三角面几何只读 | P6.3 |
| 三角壳的非线性 / 屈曲 / 温度 / 自重 / 面荷载 | ❌ 逐层拒绝 | 需要内核对 `addShell3` 扩参 |

## 被否方案

- **三角面"补成"四角面**（重复最后一个角点）：改变面积与刚度，且退化边的
  四边形壳在 MITC4 下不是三角壳；没有任何地方会报错。
- **三角面沿用 `shell4`**：IR 直接不等价（3 结点 vs 4 结点），内核会报
  `INVALID_MODEL`；即便拼一个假结点也得不到 CST/DKT 的刚度。
- **用 Newell 法向做三角化的平面法向**：自交多边形（"8" 字形）的 Newell 和恰为 0，
  会被误判成"共线退化"——用户看到的原因就错了。改取第一组不共线三点的法向。
- **把 HATCH 的全部环都建面**（外环 + 岛各建一块）：带洞区域会变成一块整面 +
  一块重叠的洞面，面积与刚度都错。
- **面荷载对三角面"折算成结点力"**（派生层替用户做）：体积力 / 面力的分配必须与
  内核同一套装配；在派生层重写一份必然漂移。与共旋单元 / P-Δ 的既有立场一致，
  折算由调用方显式完成。
- **派生 fingerprint 不升版**：三角面文档的 IR 形状确实变了（新单元类型、
  props 无 density），旧结果必须过期。升到 `default/v29`；无三角面的文档 IR 逐位不变。

## 验收

见 `docs/p6.2-surface-import-delivery.md`：真机 `docs/ui-mockups/real/p118-acceptance.mjs`
（自起服务、独立端口 5195、隔离 `/tmp`，用 `draft_io.write_dxf` 造 HATCH / 3DFACE /
闭合多段线 DXF）——预览 → 导入 → 面构件数 / 类型 / 面积 → 求解 → 与手建等价面对拍，
并逐项打印 PASS/FAIL。
