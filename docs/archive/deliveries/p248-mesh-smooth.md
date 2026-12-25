# P248 网格 M2：减面 / 平滑 / 重建

> 状态：**完成（M2）**
> 关联：[p246-mesh-weld.md](p246-mesh-weld.md)（M1 Weld/清理/补洞）、
> [p179-mesh-document.md](p179-mesh-document.md)（网格文档层）、
> [p180-solid-mesh-api.md](p180-solid-mesh-api.md)（HTTP 路由）、
> [p193-remesh.md](p193-remesh.md) / [p201-remesh-ui.md](p201-remesh-ui.md)（重网格）、
> [roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M5/M7。
> 验收：`docs/ui-mockups/real/p248-acceptance.mjs`（68/68，0 pageerror / 0 非预期
> console error / 0 原生 dialog）；回归 p246 64/64、p240 69/69、p235 81/81。

## 1. 范围

在 M1（Weld/Unweld/清理/法向/补洞/边界）之上补齐 Rhino 式网格**轻量化与重塑**
命令：

| 命令 | 语义 | 内核 |
|---|---|---|
| `mesh.reduce` | ReduceMesh：按比例或**目标面数**减三角（meshoptimizer） | `simplify` |
| `mesh.smooth` | Laplacian / Taubin λ/μ 平滑；可钉住边界、折痕特征 | `smooth`（新） |
| `mesh.rebuild` | Rebuild/Remesh：按**目标边长**或**目标面数**各向同性重建（复用 `remeshMesh`） | `remesh` |

三条命令统一是 **预览 → 应用 / 取消**，与 M1 完全同一条通道：

```
mesh.reduce                    # 预览（内核算一遍，不写文档；视口画半透明结果）
mesh.reduce ratio 0.25         # 换参数重新预览
mesh.reduce faces 200          # 按目标面数
mesh.reduce apply              # 写文档（一条 undo，对象 id/图层/名称不变）
mesh.reduce cancel             # 丢弃预览（零写入；Esc 同效）
```

`mesh.smooth` 的选项是**动词式单选项**（一次命令只解析一个选项，与 M1 一致）：

```
mesh.smooth                    # Laplacian 10 轮，保边界、保特征
mesh.smooth taubin             # Taubin λ/μ
mesh.smooth iterations 20
mesh.smooth factor 0.4
mesh.smooth boundary off       # 边界顶点也参与移动
mesh.smooth features off       # 折痕/尖角不再钉住
```

`mesh.rebuild`：

```
mesh.rebuild                   # 目标边长自动 = 当前平均边长
mesh.rebuild length 0.25       # 目标边长 0.25 m
mesh.rebuild faces 500         # 目标面数（按面积关系换算边长）
mesh.rebuild iterations 8
```

`?mesh.reduce` / `?mesh.smooth` / `?mesh.rebuild` 给出用法与全部选项；功能区原来
的「减面… / 重网格…」参数对话框**保留**（表单一次提交即写文档），两条路径共用
同一个会话端点与同一套校验口径，不是两套实现。

## 2. 内核（`bio-mesh` / `bio-mesh-manifold`）

### 2.1 减面：目标面数与目标比例

`SimplifyOptions` 新增 `targetTriangleCount`（绝对面数，≥1），与 `targetRatio`
**互斥**（同时给报 `mesh-invalid-parameter`，不静默取一种）；一个都不给时仍是
HTTP 边界的"默认减半"。超过输入面数按输入封顶（减面只能减不能加）。

**误差语义（M2 的一处行为修正）**：meshoptimizer 的 `target_error` 是"误差超过
就提前停住"。旧实现固定 1%，粗网格上会出现"要减半却只减掉几个面"（实测 16 段
圆柱 64 → 60）。M2 把**目标驱动**（比例或面数）的缺省误差上界放到 1（100%），
只有显式给 `targetError` 才收紧；实际误差由 `stats.resultError` 如实回显。验收里
同时钉了两面：细圆柱 128 → 64 精确命中、`targetError: 0` 时几乎不减。

统计 `MeshReduceStats`：`{beforeTriangles, afterTriangles, targetTriangles,
resultError}`。

### 2.2 平滑：Laplacian 与 Taubin

新纯函数 `smoothMesh(mesh, options)`（`packages/bio-mesh/src/smooth.ts`），**只改
顶点位置、不改拓扑与三角形数**，输出经 `buildMeshData` 重算面积加权顶点法向。

- **均匀 Laplacian**：`p' = p + λ·(邻居平均 − p)`，Jacobi 式（先算全部新位置再
  提交），因此结果与三角形遍历顺序无关，验收能稳定断言。
  不用余切权重：钝角三角形上会出负权、端到端不稳定，而建筑网格恰好多长条三角形。
- **Taubin**：每轮先 λ 步再 μ 步，`μ = −λ/(1 − 0.1λ)`。它抑制 Laplacian 的低频
  收缩，同轮数下体积更接近输入（验收在立方体上钉住 `Taubin > Laplacian`）。
- **保边界**（`preserveBoundary`，缺省开）：只被 1 个三角形使用的边上的顶点全部
  钉住——开平面平滑后 16 个边界顶点仍严格在 z=0，洞口/包围盒不被拉小。
- **保特征**（`preserveFeatures`，缺省开）：二面角超过 `featureAngleDeg`（缺省
  30°，与 `remesh.ts` 的硬边阈值一致）的折痕边两端钉住——立方体 8 个顶点全在
  折痕上，平滑 20 轮 0 位移、体积 1 不变。
- 参数校验：`method` 白名单、`iterations` 1..100、`factor` (0,1]、
  `featureAngleDeg` (0,180]、两个开关必须是布尔；全部 `mesh-invalid-parameter`
  + 精确 `field`。

统计 `MeshSmoothStats`：方法/轮数/步长、移动顶点、边界/特征钉住数、最大位移、
体积前后、边界边/非流形边/流形快照。

### 2.3 重建：目标边长或目标面数

`RemeshOptions` 新增 `targetTriangleCount`，与 `targetEdgeLength` 互斥。按面数时
由表面积换算目标边长（各向同性三角化下 `面积 ≈ N·(√3/4)·L²`）：

```
L = √(4·面积 / (√3·N))
```

这是**目标**不是保证：三角形不会正好等边，实际面数偏差超过 20% 会写进
`warnings`（"目标面数 96，实际 84……需要精确面数请改用 ReduceMesh"）。内核仍然
复用 `remeshMesh`（split → collapse → flip → relax → project），没有第二套
重网格实现。

`MeshKernel.remesh` 的返回值从 `MeshInfo` 改为 `MeshRebuildResult`（`{meshId,
info, stats}`），`MeshRebuildStats` 携带目标边长、目标面数、迭代轮数、输入/输出
面数与 warnings——**这些元数据以前只能到纯函数层，HTTP/UI 拿不到**（旧客户端
注释写着"HTTP 目前只回 info"）。这是 M2 顺手补齐的缺口，不是为新功能造抽象。

### 2.4 SPI 变化（一次性收口）

```ts
simplify(id, options): Promise<MeshReduceResult>   // 原 Promise<MeshInfo>
remesh(id, options):   Promise<MeshRebuildResult>  // 原 Promise<MeshInfo>
smooth(id, options?):  Promise<MeshSmoothResult>   // 新增
```

所有"产新网格"的操作现在统一返回 `{meshId, info, stats}`，输入网格一律保留；
客户端读完结果立刻 `disposeMesh` 新网格。适配层只存结果，参数错误保持 400、
其余异常归一化为 `mesh-operation-failed`。

## 3. HTTP（`/api/mesh/*`）

```
POST /api/mesh/simplify   {meshId, targetRatio?|targetTriangleCount?, targetError?}
POST /api/mesh/smooth     {meshId, method?, iterations?, factor?,
                           preserveBoundary?, preserveFeatures?, featureAngleDeg?}
POST /api/mesh/remesh     {meshId, targetEdgeLength?|targetTriangleCount?, iterations?,
                           preserveBoundary?, projectToSurface?, maxTriangles?}
```

成功响应统一 `{ok:true, info, stats}`（M2 起 simplify/remesh 也带 stats；旧字段
`info` 不变，纯增量）。校验分工与 M1 相同：HTTP 边界先判形状/范围（坏请求零
wasm 装载），内核纯函数再判一次（服务非 HTTP 调用方），两处口径一致。

## 4. 客户端

- **会话**（`geo-mesh-session.js`）：`MESH_EDIT_OPS` 扩到 9 个（新增
  `simplify/smooth/remesh`），`previewEdit / applyEdit / clearEdit` 一条通道复用到
  M2；参数在**零请求**时先拒绝（比例与面数互斥、面数为正整数、步长/轮数范围、
  开关布尔）。`pendingEdit` 保存统计快照与结果几何，应用前复核
  `definitionHash`，过期预览拒绝覆盖新几何。`remesh` 实际目标边长现在优先取
  服务端 `stats.targetEdgeLength`（自动模式也能显示内核取的平均边长）。
- **命令**：`geo-commandoptions.js` 新增 `mesh.reduce / mesh.smooth / mesh.rebuild`
  三族（含 `reduce/smooth/rebuild` short alias）；`index.js` 的预览/应用/取消、
  dock 提示行、可点击参数、Esc 清理与 M1 共用同一组函数。apply 只写一次
  `POST /api/geo/update` = **一条 undo**；预览/参数错误/内核拒绝都零写入并保留原
  对象。
- **面板**：网格统计新增**平均边长**一行（去重无向边长平均，与重网格对话框的
  默认目标同口径）；减面/平滑/重建应用后顶点/边/三角/边界边/边界环/非流形边/
  体积/面积/平均边长随文档几何立即刷新。验收里重建把立方体平均边长
  1.138 m → 0.425 m，面板与内核数字一致。

## 5. 实测（p248 68/68）

- 夹具：32 段闭合圆柱（128 三角，减面）、4×4 起伏平面（25 顶点 / 32 三角 /
  16 条边界边，平滑）、闭合立方体（8 顶点 / 12 三角，保特征与重建）+ 一条直线
  （回归：非网格不受影响）。
- 减面：无参预览 → 128 → 64（误差 0.91%），视口半透明预览、dock 提示/5 个选项；
  预览 undo 深度不变，apply 一条 undo，面板三角 64，`u` 回 128；`faces 32` 命中 32。
- 平滑：默认 Laplacian 10 轮移动 9 个内部顶点、16 个边界钉住、0 个特征；
  apply 后平面起伏 0.7200 → 0.0035、边界严格 z=0、拓扑仍 32 三角；`u` 恢复。
  Taubin 预览方法回显；立方体保特征 8 钉住 / 0 位移 / 体积 1；关特征后
  Laplacian 收缩、Taubin 同轮数体积更大（原体积 1 / Laplacian ≈1.6e-7 / Taubin ≈0.0066）。
- 重建：`faces 96` → 目标边长 0.3799 m、实际 84 三角（偏差 12.5%，不触发 20% 警告），
  平均边长 1.138 → 0.425；`length 0.25` → 12 → 232 三角、目标面数 null；
  两次 apply 各一条 undo。
- 失败保留：非法比例/步长/面数客户端拒绝（零请求、undo 深度不变）；比例+面数
  同时给、重建边长+面数同时给都报 `mesh-invalid-parameter`；开口平面减面被内核
  以 `mesh-not-manifold` 拒绝并给原文原因，文档不变、无 pending。
- Esc：边界可动预览（25 顶点移动）后 Esc → pending 清空、预览层消失、文档不变。
- 控制台：0 pageerror / 0 非预期 console error / 0 原生 dialog。

## 6. 限制

- 平滑是**均匀权重**，不做余切/法向保护/按顶点遮罩；不投影回原始曲面（重网格
  才投影）。极低面数闭合网格上 Laplacian 会明显向质心收缩（8 顶点立方体 10 轮
  几乎坍缩到 0 体积），这是算法性质：要么开保特征、要么用 Taubin、要么先细分。
- 特征判定只看二面角阈值（30°）；纹理/UV 缝、材质分界等"非几何特征"不参与钉住。
- 减面的"目标驱动默认误差 1"意味着**只保证面数、不保证形状**；要控误差必须显式
  给 `targetError`。这是刻意的取舍，误差由 `resultError`/`afterTriangles` 回报。
- 重建的目标面数是**近似**（换算 + 离散剖分），偏差 >20% 才警告；精确面数请用
  减面。
- 不处理四边面：内核契约 `MeshData` 只有三角形；平滑/减面/重建都不产生 quad。

## 7. QuadRemesh：调研缺口（**不冒充**）

本期**没有** `QuadRemesh`，也不注册同名命令伪装成已实现（验收显式断言
`mesh.quadremesh` 是未知命令）。要真做四边重网格，缺的是下面几块，不是"再包
一层命令"：

1. **算法**：Rhino 的 QuadRemesh 基于四边支配集/各向异性场（Instant Meshes
   路线）或 QuadriFlow 路线，需要方向场 + 位置场 + 整数规划/图割求解；这不是
   `remeshMesh` 加个开关能做到的。两条主流实现都要评估许可与 wasm 体积
   （Instant Meshes 为 BSD-3，QuadriFlow 为 MIT，但都带第三方依赖）。
2. **数据结构**：当前 `MeshData` 是**纯三角**（`indices` 每 3 个一三角），
   文档层、渲染、选择/统计、OBJ/STL/PLY IO 全部按三角假设。四边网格要么引入
   混合面类型（动 `bio-geo` 文档契约 + 全部下游），要么在导入时三角化——后者
   会让"四边"只在导出瞬间存在，等于没做。
3. **质量度量与验收**：四边网格的验收不是"三角形数"，而是奇异点数量/价数分布/
   四边覆盖率/边界对齐；当前没有这些指标，写了也只能靠"看起来像"通过，违反
   验收必须可复核的约定。
4. **失败模式**：方向场在薄壁/尖锐特征/非流形输入上会失败或产生自交，需要显式
   拒绝与回退到三角重建；这需要先在 `bio-mesh` 里定义"四边重建失败"的契约。

**解除条件**：先落一个最小四边场求解 spike（独立包或 worker，不污染
`MeshData` 契约），用 2–3 个建筑构件验证奇异点/覆盖率，再决定文档层是否引入
混合面。在此之前，M2 的 `mesh.rebuild` 是"三角各向同性重建"的诚实边界。

## 8. 提交

1. `feat(mesh)：M2 平滑纯函数（Laplacian/Taubin）与目标面数减面/重网格`（内核 + 测试）
2. `feat(mesh-api)：/api/mesh 新增 smooth 与目标面数参数`（HTTP + 测试）
3. `feat(cad3d)：mesh.reduce/smooth/rebuild 命令、dock 预览与平均边长统计（P248）`（客户端 + 验收 + 文档）
