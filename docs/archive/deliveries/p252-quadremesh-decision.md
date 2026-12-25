# P252 网格 M4：QuadRemesh 决策 / Spike

> 状态：**M4a 决策完成；未接入产品命令**（2026-11-30）。
> M4b-1 质量探针实测见 [p260-quadremesh-spike.md](p260-quadremesh-spike.md)：
> 保留全部面后仍不通过目标/边界/性能门槛，**产品化阻塞，不注册命令**。
> 关联：[p248-mesh-smooth.md](p248-mesh-smooth.md) §7（QuadRemesh 缺口）、
> [p250-mesh-boolean.md](p250-mesh-boolean.md)（M3 网格编辑）、
> [p193-remesh.md](p193-remesh.md)（三角各向同性重网格）、
> [p175-mesh-foundation.md](p175-mesh-foundation.md)、
> [roadmap-rhino-parity.md](../../roadmap-rhino-parity.md)。
> 代码：`packages/bio-mesh/src/quad.ts` + `quad.test.ts`（33 tests）。
> 验证：`pnpm build` / `pnpm typecheck` / `pnpm check:styles` 均 0；
> `node --test packages/bio-mesh/src/*.test.ts` 132/132。

## 1. 结论（TL;DR）

1. **本期不接任何四边重网格后端，不注册 `mesh.quadremesh`，不改文档层
   `MeshData`。** 只落数据模型、纯函数与 SPI（本文件与 `quad.ts`），避免
   “先包一层假命令”。
2. **许可证可行的路线只有两条**：AutoRemesher（MIT，必须 ≥1.0.0）与
   Instant Meshes / QuadriFlow（BSD-3）。libigl 的四边参数化在
   `include/igl/copyleft`（MIQ 依赖 CoMISo GPL-3），QuadWild 是 GPL-3.0，
   都不适合当前 MIT OR Apache-2.0 的产品分发。
3. **wasm 可行，但现成 npm 包不能直接产品化**：`autoremesher@0.1.1` 是 MIT、
   731 KB wasm、Node/浏览器都能跑；但它的 binding **丢弃所有非四边形面**，
   实测闭合输入已出现边界边，等于可能挖洞。它适合做质量探针，不适合作为
   产品内核。
4. **推荐路线**：M4b 先做 **原生 CLI 质量探针**（AutoRemesher 1.2.0 与
   Instant Meshes 各 2–3 天，同一组 3 个建筑构件、同一套指标），通过门槛后
   再自建 wasm；不要先投入 wasm 移植再发现算法不达标。
   - 首选产品候选：**AutoRemesher（自有 wasm 构建 + 完整多边形 binding）**；
   - 质量备选：**Instant Meshes**（BSD-3，场对齐 + 对称/边界/折痕，最接近
     Rhino 的算法，但 wasm 要自己剥离 GUI/TBB，成本更高）；
   - QuadriFlow 只做离线基准（要求闭合流形、Boost/Lemon 依赖重）；
   - libigl / QuadWild 不进入选型。
5. **最小接口已落**：`QuadMeshData`、`validateQuadMesh`、`quadMeshStats`、
   `triangulateQuadMesh`、`QuadRemeshOptions`、`planQuadRemesh`、
   `QuadRemeshBackend`。M4b 后端只要实现最后一个接口，不能改上层契约。

## 2. 范围与非目标

**范围（M4a）**

- 评估 quad-dominant 数据模型/库的可行性、许可证、wasm/原生、输入输出；
- 定义与现有三角 `MeshData` 的兼容边界（四边 → 三角单向转换）；
- 给出推荐路线、验收门槛与最小实现接口；
- 纯函数/类型草案/测试，不接产品命令。

**非目标（M4a 不做）**

- `mesh.quadremesh` 命令、HTTP 路由、dock 预览、undo；
- 文档层混合面类型（`MeshDef` / 选择 / 渲染 / OBJ 写出）；
- SubD 转换、UV/材质保持、guide curves、对称约束求解；
- 任何第三方依赖入库（`package.json` / lockfile 不变）。

## 3. Rhino QuadRemesh 语义拆解

参考 Rhino 8 的 [QuadRemesh 文档](https://docs.mcneel.com/rhino/8/help/en-us/commands/quadremesh.htm)：
它从曲面/网格/SubD 生成四边主导网格，核心选项是 Target Edge Length 与
Target Quad Count（二选一）、Adaptive Size、Use Surface Edges、Symmetry Axis、
Guide Curves、Detect Hard Edges、Convert to SubD。

| Rhino 能力 | 本期接口 | 说明 |
|---|---|---|
| Target Edge Length | `QuadRemeshOptions.targetEdgeLength` | 与面数互斥；`planQuadRemesh` 换算 |
| Target Quad Count | `QuadRemeshOptions.targetQuadCount` | 近似值，不是合同 |
| Adaptive Size 0–100 | `adaptiveSize` | 透传后端；AutoRemesher 有 adaptivity |
| Detect Hard Edges | `detectHardEdges` | 30° 二面角口径，具体由后端实现 |
| Symmetry X/Y/Z | `symmetryAxes` | 本期只定义参数；AutoRemesher 不支持 |
| Guide Curves | **不做** | 需要曲线投影 + 方向场约束，M4 不承诺 |
| Preserve boundaries | `preserveBoundaries` | 开放面片/裁剪面必须能保留边界 |
| Convert to SubD | **不做** | SubD 是独立路线，不能顺手冒充 |
| 输出 quad-dominant | `QuadMeshData` 3–6 边面 | 奇异点/边界允许三角面与 n-gon |

验收不能只看“看起来像四边”：必须同时看四边覆盖率、内部奇异点（价数 ≠ 4）、
边界边/水密、目标面数偏差。`quadMeshStats` 就是把这几个数字变成可复核的统计。

## 4. 候选库对比

| 候选 | 许可证 | 实现/依赖 | wasm | 输入 | 输出 | 结论 |
|---|---|---|---|---|---|---|
| [AutoRemesher](https://github.com/huxingyi/autoremesher) 1.2.0 | **MIT**（1.0.0 起；旧版 GPL-3） | C++17；Eigen(MPL2)、isotropicremesher(MIT)、meshoptimizer(MIT)；原生版 Qt5/TBB | **可行**（已有第三方 731 KB 构建） | 三角网格；源码含 MeshSeparator，1.1.0 起声明修复非流形重网格（仍需实测） | quad-dominant，3–6 边面 | **首选 wasm 候选**；必须自有 binding 保留全部面 |
| [Instant Meshes](https://github.com/wjakob/instant-meshes) | **BSD-3** | C++；Eigen(MPL2)、nanogui/GLFW、TBB | 无官方构建；需剥离 GUI/TBB 后自建 | 三角网格/点云 | 按对称类型输出纯 tri 或纯 quad；`-D` 为 tri/quad dominant；支持目标面数/边长、对称、边界、折痕 | **质量基准/备选**；wasm 成本最高 |
| [QuadriFlow](https://github.com/hjwdzh/QuadriFlow) | **BSD-3** | C++；Eigen、Boost、Lemon；可选 GUROBI/TBB | 无；Boost 图算法移植成本高 | **闭合流形**三角网格 | 纯 quad，目标面数 | 只做离线基准；不适合裁剪面/开放面片 |
| [libigl](https://libigl.github.io/license/) | 核心 MPL2；`include/igl/copyleft` 为 copyleft | C++ header-only；MIQ/CoMISo(GPL-3) | 理论可行，但许可不允许 | 三角网格 | 四边参数化 | **排除**（GPL 传染风险） |
| [QuadWild](https://github.com/nicopietroni/quadwild) | **GPL-3.0** | C++ | 无 | 三角网格 | 四边网格 | **排除**（GPL） |

补充：Blender 自带 QuadriFlow 是 Blender 整体 GPL 的一部分，不能当独立宽松
许可库使用；QuadriFlow 上游本身是 BSD-3，但依赖与构建复杂度仍高。

## 5. 许可证逐项

### 5.1 AutoRemesher：MIT，但必须锁版本

- 当前 [LICENSE](https://github.com/huxingyi/autoremesher/blob/master/LICENSE)
  是 MIT；[CHANGELOGS](https://github.com/huxingyi/autoremesher/blob/master/CHANGELOGS.md)
  明确写 1.0.0 “Relicense from GPLv3 to MIT (reimplemented MIT-incompatible
  dependencies)”，1.1.0 “Replace Geogram with a native quad parameterizer”。
- 当前 1.2.0 源码树的运行时依赖：Eigen（MPL2）、meshoptimizer（MIT）、
  isotropicremesher（MIT）；原生 GUI 另用 Qt/TBB，wasm 构建用顺序 TBB shim，
  不链接 Qt。**旧版（<1.0.0）是 GPL-3**，不能拿旧二进制。
- 仓库里的 `ACKNOWLEDGEMENTS.html` 仍保留历史 CoMISo GPL-3 段落；当前
  `src/` 已没有 CoMISo/libigl 引用。引入时必须 **锁 ≥1.0.0 的 commit**，
  并重新生成 `THIRD_PARTY_LICENSES`，不能直接复制历史声明。
- 现成 npm 包 `autoremesher@0.1.1` 声明 MIT，但 tarball 只带 MIT LICENSE，
  没带 Eigen 的 MPL2 声明；MPL2 是文件级 copyleft，分发 wasm 二进制时要能
  提供对应源文件。**结论：不直接依赖 npm 包；自建并带完整 NOTICE。**

### 5.2 Instant Meshes：BSD-3，依赖全宽松

- [LICENSE.txt](https://github.com/wjakob/instant-meshes/blob/master/LICENSE.txt)
  是 BSD-3；依赖 Eigen（MPL2）、nanogui（BSD-3）、GLFW（zlib）、TBB
  （Apache-2.0）。静态链接进 wasm 需要保留版权/许可声明，但没有 GPL 传染。
- 风险不在许可，在**移植**：主程序链接 nanogui/GLFW/OpenGL；batch 路径在
  `nanogui::init()` 之前执行，可 headless，但 wasm 构建仍需去掉 GUI 依赖。

### 5.3 QuadriFlow：BSD-3，但依赖与输入限制

- [LICENSE.txt](https://github.com/hjwdzh/QuadriFlow/blob/master/LICENSE.txt)
  是 BSD-3；CMake 依赖 Eigen、Boost、Lemon，可选 GUROBI（商业求解器）与 TBB。
- 输入要求闭合流形三角网格，输出纯 quad；对本项目大量“裁剪面/开放面片/
  薄壁”不友好。只做质量基准。

### 5.4 libigl / QuadWild：排除

- libigl 核心是 MPL2，但四边参数化/混合整数求解在 `include/igl/copyleft`；
  [官方许可页](https://libigl.github.io/license/)明确要求接受对应第三方许可，
  MIQ 使用的 [CoMISo](https://github.com/libigl/CoMISo) 是 **GPL-3.0**。
  在 MIT OR Apache-2.0 产品里静态链接会触发 GPL 义务。
- QuadWild 是 **GPL-3.0**，直接排除。

## 6. wasm / 原生可行性

### 6.1 AutoRemesher wasm：已跑通，但现成包有损

第三方构建 [liriliri/wasm-builds](https://github.com/liriliri/wasm-builds/tree/master/packages/autoremesher)
把 AutoRemesher pinned 在 upstream commit `4a49f82`（1.2.0），Emscripten 参数：

```
-O3 --bind -s MODULARIZE=1 -s ENVIRONMENT=web,worker,node
-s ALLOW_MEMORY_GROWTH=1 -s INITIAL_MEMORY=128mb -s STACK_SIZE=32mb
-s EXIT_RUNTIME=0 --no-entry
```

产物 `autoremesher.wasm` 731,220 B、glue 76,973 B；单线程（TBB 换顺序 shim），
Node 24 下加载约 32 ms。实测（临时脚本，见 §8）可以稳定产出四边形。

**关键缺陷**：[binding](https://github.com/liriliri/wasm-builds/blob/master/packages/autoremesher/src/bindings.cpp)
把 upstream `remeshedQuads()` 里 `face.size() !== 4` 的面全部 `continue` 掉。
AutoRemesher 的 `remeshedQuads()` 实际是“多边形”容器，可能含三角/五边/六边；
丢弃后闭合输入会出现边界边（§8）。产品 binding 必须返回 `faceOffsets +
faceVertices` 全量面，不能沿用 npm 包接口。

### 6.2 AutoRemesher 原生：最省事的质量探针

1.2.0 有 headless CLI（[main.cpp](https://github.com/huxingyi/autoremesher/blob/master/src/main.cpp)）：

```
autoremesher --input in.obj --output out.obj --report report.txt \
  --target-quads 50000 --edge-scaling 1.0 --sharp-edge 90 \
  --smooth-normal 0 --adaptivity 1.0 --anisotropy 1.0
```

CLI 把 `--target-quads` 在内部 ×2 转成 `targetTriangleCount`
（`src/mainwindow.cpp` 的 `parameters.targetTriangleCount = m_targetQuadCount * 2`）。
原生构建需要 Qt5/Qt6 + TBB，不是浏览器路线，但作为基线探针最快。

### 6.3 Instant Meshes：原生 batch 可，wasm 成本高

[main.cpp](https://github.com/wjakob/instant-meshes/blob/master/src/main.cpp)
的 batch 模式在 `nanogui::init()` 之前返回，CLI 支持：

```
InstantMeshes in.obj -o out.obj -f <faces> -s <edge length>
  -r 4 -p 4 -c <crease angle> -b -D
```

`-f`/`-s` 二选一，`-r/-p` 方向/位置对称（2/4/6），`-b` 对齐边界，`-c` 折痕
角，`-D` 生成 tri/quad dominant 而非纯 quad。它最接近 Rhino 的场对齐路线，
但二进制仍链接 nanogui/GLFW/TBB/OpenGL；wasm 要剥离 viewer 并替换线程，估计
5–8 人日，不建议在质量未验证前先做。

### 6.4 结论表

| 路线 | 可行性 | 估计成本 | 建议 |
|---|---|---|---|
| AutoRemesher 原生 CLI 探针 | 高 | 1–2 人日 | **先做** |
| AutoRemesher 自有 wasm + 全量 binding | 高（已有参考构建） | 3–5 人日 | 质量通过后做 |
| Instant Meshes 原生 batch 探针 | 高 | 1–2 人日 | **并行做质量基准** |
| Instant Meshes 自有 wasm | 中（要剥 GUI/TBB） | 5–8 人日 | 仅当质量显著更好 |
| QuadriFlow 原生 | 中（Boost/Lemon） | 2–4 人日 | 只做离线基准 |
| libigl / QuadWild | 许可/输入限制 | — | 不采用 |

## 7. 输入/输出与现有三角 `MeshData` 的兼容

**输入**：现有 `MeshData` 是纯三角（`indices` 每 3 个一三角），直接作为后端
输入；`normals` 不参与重网格，后端按位置重建。`faceOfTriangle` 不保留（重网格
后拓扑已变，保留会误导）。

**输出**：`QuadMeshData`：

```ts
interface QuadMeshData {
  positions: Float32Array          // 每 3 个数一个顶点
  faceOffsets: Uint32Array         // 面数 + 1，面 f 是 [offsets[f], offsets[f+1])
  faceVertices: Uint32Array        // 面顶点下标，顺序即绕序
}
```

- 面大小允许 3–6；四边主导网格在奇异点/边界会出现三角面与 5/6 边面；
- 不存 normals：法向由几何重算，避免后端法向与绕序不一致；
- 保留**全部**面，不允许后端丢 n-gon；丢弃会产生洞，`quadMeshStats` 会看到
  `boundaryEdges > 0`。

**与三角下游的桥**：`triangulateQuadMesh()` 扇形三角化，保留绕序，重算面积
加权法向，`faceOfTriangle` 全 0。它只用于“视口/选择/`writeObj`/结构网格输入”
这些只认三角的地方；**三角化结果不能当 M4 验收对象**，四边信息在转换时丢失。

**IO 现状**：

- `parseObj` 会把 n-gon 扇形三角化，`writeObj` 只写三角。用它们往返会丢掉
  “四边”这件事；M4b 要么后端直接返回数组（推荐），要么补一个 quad-aware OBJ
  reader/writer（M4c）。
- 文档层持久化仍应存三角网格或重网格参数，不能在 M4a 阶段把 `QuadMeshData`
  塞进 `MeshDef`。M4c 再决定“文档对象存 quad + 三角缓存”还是“独立对象类型”，
  那是一次跨 `bio-geo` / 渲染 / 选择 / HTTP 的契约变更，不能顺手做。

**质量统计口径**（`quadMeshStats`）：

- `quadRatio = quadCount / faceCount`；空网格为 0（不是 NaN）；
- `boundaryEdges`（1 面边）、`nonManifoldEdges`（>2 面边）、
  `inconsistentEdges`（2 面同向）分开报；
- `irregularInteriorVertices`：内部价数 ≠ 4；`irregularBoundaryVertices`：
  边界价数不在 {2,3}；
- `eulerCharacteristic = V - E + F`；`watertight = 无边 + 无非流形 + 朝向一致`。

## 8. 实测（临时 spike，不入库）

环境：Node 24.19.0，`autoremesher@0.1.1`（wasm 731 KB），夹具用 upstream 的
`cube-sphere.obj`（162 顶点 / 198 三角，闭合，体积 1.4096、面积 10.5821）。
脚本在 `/tmp`，没有进仓库；数字只用于判断方向，不是生产基准。

| 输入 | `targetTriangleCount` | 输出四边形 | 顶点 | 耗时 | 边界边 | 体积（相对输入） |
|---|---:|---:|---:|---:|---:|---:|
| cube-sphere | 1,000 | 272 | 278 | 295 ms | 0 | 1.2215（−13.4%） |
| cube-sphere | 3,000 | 880 | 889 | 427 ms | 10 | 1.3630（−3.3%） |
| cube-sphere | 20,000 | 5,782 | 5,796 | 4.36 s | 28 | — |
| cube-sphere | 50,000 | 14,401 | 14,418 | 9.99 s | 38 | — |
| cube-sphere | 100,000 | 26,092 | 26,119 | 25.1 s | 78 | — |
| 单位立方体 | 100 | 51 | 53 | — | 0 | 0.7000（−30%） |
| 单位立方体 | 1,000 | 466 | 468 | — | 0 | 0.9915（−0.85%） |
| 2×2 开口平面 | 1,000 | 433 | 472 | — | 76 | 面积 3.9593（输入 4） |

Node 进程峰值 RSS 约 316 MB（两次 remesh；含 Node 基线），wasm 初始 128 MB、
栈 32 MB、上限 2 GB，单线程。

**从这组数字能下的结论**：

1. **现成 wrapper 会挖洞**：闭合 cube-sphere 在 target ≥3000 就出现边界边。
   wrapper 丢弃 n-gon，无法区分“丢弃造成”还是“算法产生”；两种都必须由
   自有 binding + 水密验收解决。这是不能直接采用 npm 包的决定性原因。
2. **目标面数不是合同**：`targetTriangleCount=1000` 只出 272 个四边形；
   upstream CLI 的 `Target Quads` 还要 ×2。绝对不能在 UI 上把目标当结果，
   必须显示 `stats.quadCount` 与实际边长。
3. **粗目标会缩体积/面积**：立方体 target 100 体积 −30%；cube-sphere
   target 1000 体积 −13.4%。建筑构件验收必须规定“生产密度”，不能用极粗目标
   通过。
4. **开放边界会被改写**：2×2 平面输入 4 条边界边，输出 76 条；`preserveBoundaries`
   不能只当布尔开关，必须实测边界偏差。
5. **速度**：100k target 约 25 s / 26k 四边形（单线程 Node），离“交互式预览”
   还有距离；预览必须降采样或 worker + 进度。

**复现**（临时，不提交）：

```bash
mkdir -p /tmp/p252-quad && cd /tmp/p252-quad
npm pack autoremesher@0.1.1 && tar xzf autoremesher-0.1.1.tgz
# 用 Node 读取 cube-sphere.obj，调用
#   remesh({ vertices, indices, targetTriangleCount, modelType:'hardSurface' })
# 统计 indices.length/4、边界边、computeVolume/computeArea。
```

## 9. 推荐路线

### M4a（本期，已完成）

数据模型 + 校验/统计/三角化/规划 + SPI + 测试；没有依赖、没有命令。

### M4b-1：原生质量探针（2–3 人日，已完成，见 p260）

同一组 3 个建筑构件夹具（建议：带洞的墙板、L 形墙、薄壁箱体；另加单位立方体
与圆柱做回归）：

1. AutoRemesher 1.2.0 原生 CLI，`--target-quads` 取 1k / 10k / 50k；
2. Instant Meshes batch，`-f` 取同等面数，开/关 `-b`、`-c`、`-r 4 -p 4`；
3. 直接解析 OBJ 多边形（不经过 `parseObj`，避免提前三角化）；
4. 套 §11 指标，输出一份 `docs/p252-quadremesh-spike.md`（M4b 再写）。

**决策门**：如果两者都过不了水密/目标/体积门槛，停止 QuadRemesh 产品化，
把 `mesh.quadremesh` 保持为未知命令；不要用 wasm 工程化去救算法。

### M4b-2：自有 wasm（3–5 人日，仅在探针通过后）

- 从 pinned commit 构建（AutoRemesher 或 Instant Meshes），**自写 binding**：
  返回 `positions + faceOffsets + faceVertices`（全部面），可选返回阶段耗时；
- Node worker / sidecar，显式预算（`maxQuads`、内存、超时），失败抛
  `MeshKernelError`；
- 实现 `QuadRemeshBackend`，接 `planQuadRemesh` 的目标换算；
- 带 `THIRD_PARTY_LICENSES` 与 wasm 校验和（sha256）锁定。

### M4b-3：验收（2–3 人日）

在真实建筑构件上出报告：四边覆盖率、奇异点、边界/水密、目标偏差、体积/面积
偏差、耗时/内存、确定性。通过后才进 M4c。

### M4c：文档层 + 命令（5–8 人日，另立任务）

- 决定 `MeshDef` 存 quad + 三角缓存，还是独立对象类型；
- `mesh.quadremesh` 命令 + dock 预览 + 一条 undo + 失败保留；
- quad-aware OBJ 导出；面板显示四边覆盖率/奇异点/边界；
- 验收前不注册命令（与 p248 §7 的“不冒充”一致）。

## 10. 最小实现接口

本期已落（`packages/bio-mesh/src/quad.ts`）：

```ts
interface QuadMeshData {
  positions: Float32Array
  faceOffsets: Uint32Array
  faceVertices: Uint32Array
}

function validateQuadMesh(mesh: unknown): QuadMeshIssue[]
function quadMeshStats(mesh: QuadMeshData): QuadMeshStats
function triangulateQuadMesh(mesh: QuadMeshData): MeshData

interface QuadRemeshOptions {
  targetQuadCount?: number
  targetEdgeLength?: number
  adaptiveSize?: number
  detectHardEdges?: boolean
  symmetryAxes?: readonly ('x' | 'y' | 'z')[]
  preserveBoundaries?: boolean
  maxQuads?: number
  seed?: number
}

function validateQuadRemeshOptions(options: unknown): QuadRemeshOptionIssue[]
function planQuadRemesh(input: MeshData, options: QuadRemeshOptions): QuadRemeshPlan

interface QuadRemeshBackend {
  readonly id: string
  remesh(input: MeshData, options: QuadRemeshOptions): Promise<QuadRemeshResult>
}
```

调用顺序（M4b 伪代码）：

```ts
const plan = planQuadRemesh(triangleMesh, options)       // 纯函数，先算预算/目标
const result = await backend.remesh(triangleMesh, options) // 后端产全量多边形
const issues = validateQuadMesh(result.quadMesh)         // 结构闸门
const stats = quadMeshStats(result.quadMesh)             // 质量指标
const triangleView = triangulateQuadMesh(result.quadMesh) // 只给旧下游显示
```

**后端契约（写进 M4b 任务书）**：

- 输入三角 `MeshData`，输出 `QuadMeshData`；**不允许丢面**，非四边形也必须
  保留在 `faceVertices`（面大小 3–6）；
- 目标参数二选一；`planQuadRemesh` 只做数学换算，不承诺后端精度；
- 失败抛 `MeshKernelError`（`mesh-invalid-parameter` / `mesh-not-manifold` /
  `mesh-operation-failed`），不抛字符串；
- 结果带 `backend` 标识、实际目标、warnings；
- 不读文档、不写文档、不注册命令；是否接 UI 由 M4c 决定。

## 11. 验收门槛（M4b）

| 指标 | 门槛 | 理由 |
|---|---|---|
| 结构校验 | `validateQuadMesh` 0 问题 | 布局/索引/面大小硬门槛 |
| 丢面 | 0（输出面数 = 后端报告面数） | 丢 n-gon 会挖洞 |
| 水密一致性 | 闭合输入输出 `boundaryEdges=0`；开放输入边界偏差 ≤1% 对角线 | 不能把实体变壳 |
| 四边覆盖率 | `quadRatio ≥ 0.90` | 低于 90% 不叫 quad-dominant |
| 内部奇异点 | `irregularInteriorVertices / interiorVertexCount ≤ 0.05` | 拓扑质量 |
| 目标偏差 | `|actual - requested| / requested ≤ 0.25` | 目标不是合同，但要有界 |
| 边长偏差 | 平均边长相对目标 ≤20% | 尺度相关 |
| 体积/面积 | 闭合体体积误差 ≤2%（生产密度）；开放面片面积误差 ≤2% | 几何保真 |
| 性能 | 100k 四边形 ≤20 s（单 worker）；wasm ≤2 MB | 可交互/可部署 |
| 内存 | Node 进程 RSS ≤512 MB | 与现有 wasm 预算一致 |
| 确定性 | 同输入 + 同 seed 输出一致 | 可复核 |

## 12. 成本估算

| 工作 | 人日 | 说明 |
|---|---:|---|
| M4a 数据模型/纯函数/测试 | 1–2 | 本期已完成 |
| M4b-1 原生质量探针 | 2–3 | 两套 CLI、3 个夹具、指标脚本 |
| M4b-2 自有 wasm + binding + worker | 3–5 | AutoRemesher；Instant Meshes 另加 5–8 |
| M4b-3 验收报告 | 2–3 | 真实构件 + 回归 |
| M4c 文档层/命令/UI/OBJ | 5–8 | 跨 `bio-geo`/渲染/选择/HTTP |
| 许可/CI/供应链评审 | 1 | pinned commit、NOTICE、sha256 |
| **合计** | **12–20** | 不含 Instant Meshes wasm 的额外 5–8 |

## 13. 风险与对策

- **许可证版本**：AutoRemesher 旧版 GPL-3；只允许 ≥1.0.0 的 pinned commit，
  重新生成 NOTICE；npm 包许可声明不全，不直接依赖。
- **供应链**：第三方 wasm 由单一维护者发布；即使有 provenance，也自建/锁
  sha256，不把 `autoremesher@0.1.x` 写进生产依赖。
- **算法质量**：粗目标缩体积、开放边界被改写、薄壁/尖角失败；用 §11 门槛
  在真实构件上先测，不达标就停。
- **wasm 运行时**：32 MB 栈、128 MB 初始、2 GB 上限、单线程；大模型要
  worker 隔离 + 预算拒绝，不能阻塞主线程。
- **数据模型**：3–6 边面 + 无 normals；OBJ 写出/文档持久化未做；M4c 前不
  改 `MeshDef`。
- **范围蔓延**：guide curves/SubD/UV 不在 M4；不要用“先接命令再补质量”的
  方式绕过验收。

## 14. 本期的提交

1. `feat(mesh)：四边主导网格数据模型/校验/统计/三角化与目标规划（P252 M4a）`
   —— `quad.ts` + `quad.test.ts` + `index.ts` 导出。
2. `docs(mesh)：QuadRemesh 选型/许可/wasm 可行性与推荐路线（P252）`
   —— 本文件。

不 push、不 merge；不注册 `mesh.quadremesh`。

## 15. 参考

- Rhino 8 QuadRemesh：<https://docs.mcneel.com/rhino/8/help/en-us/commands/quadremesh.htm>
- AutoRemesher：<https://github.com/huxingyi/autoremesher>
  - LICENSE：<https://github.com/huxingyi/autoremesher/blob/master/LICENSE>
  - CHANGELOG（GPL→MIT）：<https://github.com/huxingyi/autoremesher/blob/master/CHANGELOGS.md>
  - CLI：<https://github.com/huxingyi/autoremesher/blob/master/src/main.cpp>
- Instant Meshes：<https://github.com/wjakob/instant-meshes>
  - LICENSE（BSD-3）：<https://github.com/wjakob/instant-meshes/blob/master/LICENSE.txt>
  - CLI：<https://github.com/wjakob/instant-meshes/blob/master/src/main.cpp>
- QuadriFlow：<https://github.com/hjwdzh/QuadriFlow>
  - LICENSE（BSD-3）：<https://github.com/hjwdzh/QuadriFlow/blob/master/LICENSE.txt>
- libigl 许可（MPL2 + copyleft 子目录）：<https://libigl.github.io/license/>
- CoMISo（GPL-3）：<https://github.com/libigl/CoMISo>
- QuadWild（GPL-3.0）：<https://github.com/nicopietroni/quadwild>
- AutoRemesher wasm 构建：<https://github.com/liriliri/wasm-builds/tree/master/packages/autoremesher>
  - binding（丢弃非四边形）：<https://github.com/liriliri/wasm-builds/blob/master/packages/autoremesher/src/bindings.cpp>
  - build flags：<https://github.com/liriliri/wasm-builds/blob/master/packages/autoremesher/build.sh>
- npm 包：<https://www.npmjs.com/package/autoremesher>
