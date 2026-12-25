# P262 MeshToNURBS：三角网格 → 多面 B-Rep 的可行性与最小路径

> 状态：**完成（2026-11-30）**。分支 `feat-mesh-to-nurbs`，基于 main `693b70a3`。
> 结论先行：**可行**。原生 sidecar 能把三角网格转成合法的 OCCT 多面 B-Rep
> （`BRepCheck_Analyzer` valid），字节可被 P259 的 wasm `restoreGeoBrep` 读回并
> 落成 `polysurface`；但它**不是**外部 CAD 交换格式（3dm 仍只走网格、STEP 未绑定），
> 且非共面网格的 BRep 体积受 P259 的 8 MB `brepBase64` 上限约束（约 5,800 三角）。
> 关联：[native-occt-sidecar.md](../../native-occt-sidecar.md)（K2）、
> [native-occt-k3.md](../../native-occt-k3.md)（K3）、
> [p259-polysurface.md](p259-polysurface.md)（BRep 快照/还原/落库）、
> [p260-quadremesh-spike.md](p260-quadremesh-spike.md)（同类的"先探针再产品化"口径）。
> 验收：`docs/ui-mockups/real/p262-acceptance.mjs`（**≥15 断言**；真机
> native→wasm 交叉 **3/3**）。

## 1. 结论（TL;DR）

1. **技术路径成立**：逐三角形 `BRepBuilderAPI_MakePolygon` + `MakeFace` 建平面
   face，按容差 `BRepBuilderAPI_Sewing` 缝成 shell；闭合单壳提升为 `TopoDS_Solid`。
   `ShapeUpgrade_UnifySameDomain` 把同一平面上的相邻三角并成一张面。
2. **质量**：12 三角立方体合并后 **6 面 / 12 边 / 8 顶点**、面积 **6**、体积 **1**、
   `valid=true`；四面体体积 **1/6**、面积 **2.366025**；开口平面 **1 面**、面积 **1**、
   非实体、有自由边。面积/体积来自 GProp 精确积分，不是网格反算。
3. **体积收益取决于共面合并**：1,200 三角的细分立方体合并后仍是 **6 面**、
   BRep **2,151 B**（不合并是 1,200 面 / **805 KB**，**374×**）。非共面地形
   1,922 三角 → 1,922 面 / **2.01 MB**（约 **1.07 KB/三角**）。
4. **可持久化已验证**：native 写出的 BRep 字节交给 demo 的 wasm 内核
   `restoreGeoBrep` → 6 面、面积 6、体积 1、valid；再 `captureGeoBrep` 得到
   P259 快照（拓扑面面积/边/显示网格）。**没有** sidecar 的机器上，真机测试与
   验收项全部 **显式 SKIP**（不是"跳过即通过"）。
5. **明确不做/不能做**：不注册 UI 命令（P1 只到 sidecar + 客户端 + 最小 HTTP）；
   不声称能导出 STEP/3dm Brep；不把非共面大网格塞进 8 MB 文档上限；不把
   非流形/未焊接网格"缝"成合法实体（`valid` 如实为 false）。

## 2. 目标与边界

Rhino 的 `MeshToNURBS` 把网格的每个面变成一张平面多重曲面；P259 已经把
"多面 B-Rep 快照"落成文档对象（`polysurface`），但当时唯一的 BRep 来源是
wasm 内核的曲面编辑/缝合链——**没有"从网格来"的入口**。P262 回答三个问题：

1. 三角网格 → OCCT 多面 B-Rep 在原生 sidecar 里能否稳定做出来？
2. 做出来的 B-Rep 是否**合法**、能否被现有 P259 通道**持久化/读回**？
3. 代价（时间、BRep 体积、文档上限、调用链）是什么，值不值得产品化？

非目标（本期不做）：

- 不接 `cad3d.mesh.to-nurbs` 命令、不改文档层、不做 UI；
- 不做 STEP/IGES/3dm Brep 导出（sidecar 构建没有 DataExchange；wasm 的
  `export` 只吃 body，不吃 `brep-N`）；
- 不做非流形/自交网格的修复或重新三角化（`BRepBuilderAPI_Sewing` 不保证）；
- 不做 coplanar 合并之外的面片拟合（不把网格拟合成 B 样条曲面）。

## 3. 实现

### 3.1 sidecar（`native/occt-sidecar`）

新增方法 `meshToBrep`（NDJSON，session 内句柄 `shape-N`）：

```json
{
  "sessionId": "session-1",
  "mesh": { "positions": [x0,y0,z0, …], "indices": [i0,i1,i2, …] },
  "mergeCoplanar": true,
  "tolerance": 1e-6,
  "deflection": 0.01
}
```

流程（`src/geometry.cpp` 的 `meshToBrep`）：

1. **解析/校验**：`positions` 长度为 3 的倍数、坐标有限且 |x| ≤ 1e9（米）；
   `indices` 为整数、在顶点范围内、三角形不重复顶点、面积 > 1e-12 m²
   （退化三角形带索引报 `sidecar-invalid-parameter`）。
2. **逐三角建面**：`BRepBuilderAPI_MakePolygon(p1,p2,p3,Close=true)` →
   `BRepBuilderAPI_MakeFace(wire, OnlyPlane=true)`。
3. **缝合**：`BRepBuilderAPI_Sewing(tolerance)`，默认 `1e-6` m；顶点必须在容差内
   重合才会共享边（未焊接的 T-junction 会留自由边，结果如实是开口 shell）。
4. **合并共面**（`mergeCoplanar=true`，默认）：
   `ShapeUpgrade_UnifySameDomain(shape, true, true, false)` 把同平面相邻面并成一张。
5. **提升实体**：恰好一张壳且 `BRep_Tool::IsClosed(shell)` 时
   `BRepBuilderAPI_MakeSolid(shell)`；否则保留 shell/复合体。
6. **朝向规范化**：GProp 体积为负说明绕向朝内；翻壳（必要时翻整 shape）重建
   Solid，让 P259 的 `volume > 0` 判定成立。`windingNormalized` 如实回传。
7. **统计**：`faceCount/edgeCount/vertexCount` 用 `TopExp::MapShapes`
   取**唯一**子形状（不是按面引用重复计数）；逐面面积 GProp；边折线用
   `BRepAdaptor_Curve` + `GCPnts_QuasiUniformDeflection`；显示网格用既有
   `BRepMesh_IncrementalMesh`（`faceOfTriangle` 指向合并后的面）。
8. **序列化 + 往返校验**：`BRepTools::Write(..., theWithTriangles=false,
   TopTools_FormatVersion_VERSION_1)`，base64 返回；返回前用 `BRepTools::Read`
   读回，面数/面积（相对 1e-7）不一致即失败。**V1** 不是随手选的：wasm 的
   `opencascade.js 1.1.1` 读 V3 拓扑会报 `File was not written with this version
   of the topology`，V1 是两代 OCCT 都能读的最小公分母（实测见 §5）。

资源上限：`kMaxMeshToBrepTriangles = 10,000`（`sidecar.hpp`）。逐三角建面的
BRep 文本约 1 KB/三角：7,938 三角实测 13.9 s / 8.5 MB，10,000 三角约 17 s /
10.5 MB，仍在客户端 30 s 超时内；更大的网格必须先合并共面/抽稀/分块。

### 3.2 线协议与客户端（`packages/bio-occt-native`）

- `NATIVE_SIDECAR_METHODS` 加 `meshToBrep`；`NativeSidecarCapabilities` 加
  `meshToBrep`。**能力项缺失按 false**：旧 sidecar 不需要改协议版本，客户端在
  调用前报 `sidecar-capability-missing`，不会发出未知方法。
  `protocolVersion` 保持 **1**（信封与既有字段未变，纯加法）。
- `NativeMeshBrepSpec` / `NativeMeshBrepResult` / `parseMeshBrepResult`：
  字节 base64 严格解码（字符集/长度/`byteLength` 一致）、拓扑计数自洽
  （`faceAreas` 长度 = faceCount、`edges` 长度 = edgeCount、面下标不越界、
  `closed` 与 free/non-manifold 计数一致）、显示网格复用 `parseWireMesh`。
  单次响应 BRep 字节上限 32 MB（协议层）；高于 P259 文档层的 8 MB。
- 客户端输入校验：类型化数组摊平（避免 `JSON.stringify` 把 TypedArray 变成
  对象）、下标整数/范围、三角数上限；超限报 `sidecar-limit-exceeded`。
- `NativeOcctKernel.meshToBrep(spec)`：native-only 扩展（不在 `SolidKernel`
  契约里）；握手未声明能力或缺传输方法时以 `solid-kernel-unavailable` 明确拒绝。

### 3.3 最小 HTTP（`examples/bio-demo-web`）

| 方法 + 路径 | 请求 | 响应 |
|---|---|---|
| `POST /api/native/brep/mesh-to-nurbs` | `{positions, indices, mergeCoplanar?, tolerance?, deflection?}` | `{ok:true, meshToBrep:{brepBase64, byteLength, faceCount, edgeCount, vertexCount, solid, closed, valid, windingNormalized, area, volume?, bounds, mesh, topology}}` |

- 与 `/api/native/surface/*` 共用同一个 sidecar 内核/可用性视图；没有 binary
  时 **503 `geometry-native-unavailable`**，原因含 `BIO_OCCT_NATIVE_BIN` 与构建指引。
- 未知路由/非 POST → 404 `native-brep-unknown-route`；坏 JSON/坏网格 →
  400 `native-surface-invalid`（与原生曲面同一错误族）。
- 落库路径（两步，不新增文档代码）：native `brepBase64` → 既有
  `POST /api/solid/brep/restore` 得到 wasm `brep-N`（kind=`polysurface`）→
  P259 的 `captureGeoBrep` / `buildPolySurfacePayload` 写 `polysurface`。
- **UI 命令未接**：`cad3d` 客户端与 i18n 里搜不到 `mesh-to-nurbs` / `meshToBrep`；
  这是 P1 的明确边界（见 §7）。

## 4. 实测（真机 sidecar，OCCT 7.9.1）

环境：Ubuntu 22.04 / GCC 11.4 / 16 核；sidecar 二进制 424 KB，动态链接 K2 的
14 个 TK 库。测试命令见 §8。

### 4.1 几何正确性

| 场景 | 输入三角 | 合并后 | 边 / 顶点 | 面积 | 体积 | BRep 字节 | 判定 |
|---|---:|---:|---:|---:|---:|---:|---|
| 单位立方体 | 12 | **6 面** | 12 / 8 | 6 | 1 | **4,631 B** | valid / solid / closed |
| 单位立方体（不合并） | 12 | 12 面 | 18 / 8 | 6 | 1 | 6,932 B | valid / solid / closed |
| 四面体 | 4 | 4 面 | 6 / 4 | 2.366025 | 0.166667 | 2,701 B | valid / solid（朝向被规范化） |
| 单位开口平面 | 2 | **1 面** | 4 / 4 | 1 | — | 691 B | valid / shell / 自由边 4 |
| 单位开口平面（不合并） | 2 | 2 面 | 5 / 4 | 1 | — | 1,204 B | valid / shell |
| 2×2 m 平面网格（20×20） | 800 | **1 面** | 4 / 4 | 4 | — | 715 B | valid / shell |
| 细分立方体（每面 10×10） | 1,200 | **6 面** | 12 / 8 | 6 | 1 | **2,151 B** | valid / solid |
| 细分立方体（不合并） | 1,200 | 1,200 面 | 1,800 / 602 | 6 | 1 | 805,042 B | valid / solid |
| 2×2 m 正弦地形（31×31） | 1,922 | 1,922 面 | 2,945 / 1,024 | 1.092998 | — | 2,012,577 B | valid / shell |
| 2×2 m 正弦地形（63×63） | 7,938 | 7,938 面 | 12,033 / 4,096 | 1.093242 | — | 8,491,131 B | valid / shell |

面积/体积是 GProp 精确积分（与解析值误差 < 1e-9）；`valid` 来自
`BRepCheck_Analyzer`。**面数/边数/顶点数是唯一子形状数**（`TopExp::MapShapes`），
与 P259 的 wasm 快照计数口径不同（wasm 按 `TopExp_Explorer` 计引用次数，同一个
立方体恢复后报 24 条边/48 个顶点）——差的是计数口径，不是几何。

### 4.2 时间与体积

| 场景 | 三角 | 耗时 | BRep 文本 | base64 | 每三角文本 |
|---|---:|---:|---:|---:|---:|
| 立方体（合并） | 12 | 18 ms | 4,631 B | 6,176 B | 386 B |
| 细分立方体（合并） | 1,200 | 674 ms | 2,151 B | 2,868 B | 1.8 B（合并收益） |
| 细分立方体（不合并） | 1,200 | 1.54 s | 805,042 B | 1,073,392 B | 671 B |
| 地形（合并/不合并等价） | 1,922 | 2.59 s | 2,012,577 B | 2,683,436 B | 1,047 B |
| 地形（合并/不合并等价） | 7,938 | 13.86 s | 8,491,131 B | 11,321,508 B | 1,070 B |

**结论：约 1.07 KB 文本/三角（≈1.43 KB base64/三角）。** P259 的文档上限
`brepBase64 ≤ 8 MB` 对应 **≈5,800 三角**（8 MB base64 解码约 6 MB 文本）。
10,000 三角（sidecar 上限）会产出约 10.5 MB 文本 / 14 MB base64——**能过协议
（64 M 字符/行），但过不了文档层 8 MB**。共面合并能把"建筑盒子"类网格压到
6 面/2 KB；非共面网格没有这个红利，必须抽稀或分块。

## 5. "合法 / 可导出 polysurface"评估

| 问题 | 结论 | 依据 |
|---|---|---|
| 是合法 B-Rep 吗？ | **是**（对规则网格） | `BRepCheck_Analyzer` valid；闭合单壳自动提升 Solid；面积/体积与解析值一致 |
| 能持久化吗？ | **能** | BRep 字节经 P259 `restoreGeoBrep` 读回：6 面、面积 6、体积 1、valid；再 `captureGeoBrep` 拿回拓扑/网格 |
| 能导出 3dm 的 Brep 吗？ | **不能** | P259 §5 已定：3dm 只把 polysurface 的显示网格写成 `Mesh`；Rhino Brep/NURBS 序列化未落地 |
| 能导出 STEP 吗？ | **不能** | sidecar 构建关掉了 DataExchange；wasm 的 `export(bodyId, format)` 只吃 body，不吃 `brep-N` |
| 能跨 OCCT 版本读吗？ | **V1 格式可以** | 用 V3 写时 wasm（opencascade.js 1.1.1）报 `File was not written with this version of the topology`；改 V1 后 restore 成功 |
| 非流形/自交网格呢？ | **如实失败或 valid=false** | Sewing/Unify 不保证；返回的 `valid` 是 `BRepCheck_Analyzer` 的结论，不是"没抛异常" |
| 朝内绕向呢？ | **规范化成外向实体** | GProp 体积为负 → 翻壳重建 Solid，`windingNormalized=true`；否则 P259 会把实体读成非实体 |

一句话：**"可持久化/可回读的合法 polysurface"成立；"外部 CAD 可直接打开的
交换格式"不成立**。后者的缺口在 3dm/STEP 导出，不在本次转换。

## 6. 与 P259 的关系

- P259 的 `polysurface` 文档对象需要三份数据：`brepBase64`、`topology`、`mesh`。
  本方法返回的正是同一组口径的字节/拓扑/网格，差别是来源为 native。
- 落库不需要新文档代码：`POST /api/native/brep/mesh-to-nurbs` → `brepBase64`
  → `POST /api/solid/brep/restore` → `captureGeoBrep`/`buildPolySurfacePayload`。
- **计数口径差异**（必须知道）：native 报唯一子形状数；wasm 的
  `captureGeoBrep` 按引用次数计边/顶点（同一个 6 面立方体恢复后 edgeCount=24）。
  属性面板显示的是后者。P1 不改 wasm 计数（那是 P259 的既有口径），只在文档
  里说明；后续若统一，应把 `GeoBrepSnapshot` 的计数定义写进契约。

## 7. 已知限制（如实）

1. **BRep 体积是主瓶颈**：非共面网格 ≈1.07 KB 文本/三角，8 MB `brepBase64`
   上限只够 ≈5,800 三角；10,000 三角（协议上限）能返回但落不了库。
2. **合并只对严格共面有效**：`UnifySameDomain` 按平面/角度容差合并，`tolerance`
   内共面才行；轻微起伏的地形会保留逐面（1,922 面就是 1,922 张平面）。
3. **缝合容差固定语义**：`tolerance` 默认 1e-6 m；顶点没焊在一起（T-junction、
   重复顶点）会留自由边，结果如实是开口 shell（`closed=false`），不自动修补。
4. **不处理非流形/自交**：3 张以上面共享一条边、面片穿插时，Sewing 结果可能
   非法；方法返回 `valid=false` 的真实 B-Rep（或直接失败），不伪造 valid。
5. **朝向规范化会翻转实体**：几何不变、体积转正；`windingNormalized=true`
   告诉调用方发生过翻转。没有逐面翻转，只翻壳/整 shape。
6. **BRep 格式 V1**：为兼容 wasm 的旧 OCCT；不写三角化（显示网格单独返回）。
   若未来升级 wasm 内核，可再评估 V2/V3（V1 仍可读）。
7. **UI 命令未接**：没有 `cad3d.mesh.to-nurbs`、没有文档对象创建、没有 undo；
   客户端要自己串"转换 + restore"两步。P1 的边界，不是能力缺失。
8. **计数口径不同**：见 §6；不要把 native 的 edgeCount 与 wasm 快照的 edgeCount
   当同一指标比较。
9. **性能上限**：10,000 三角约 13.6 s（单线程 sidecar）；默认 30 s 超时下再大
   会被杀进程，不产生部分结果。

## 8. 验证命令与实测

```bash
# 1) 构建 sidecar（OCCT 在 /tmp，不入库）
native/occt-sidecar/scripts/build-sidecar.sh \
  --build-dir /tmp/bio-occt-sidecar-build-p262 \
  --prefix /tmp/bio-occt-sidecar-p262

# 2) 原生真机单测（无 binary 时整组 skipped）
BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar-p262/bin/bio-occt-sidecar \
  node --test packages/bio-occt-native/src/native.integration.test.ts

# 3) native BRep → wasm restore → P259 快照（交叉验证 3/3）
BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar-p262/bin/bio-occt-sidecar \
  node --test examples/bio-demo-web/src/solid-mesh-brep.integration.test.ts

# 4) HTTP 服务（真机）
BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar-p262/bin/bio-occt-sidecar \
  node --test examples/bio-demo-web/src/native-surface-api.integration.test.ts

# 5) 契约/单元测试
node --test packages/bio-occt-native/src/*.test.ts
node --test examples/bio-demo-web/src/native-surface-api.test.ts

# 6) 全仓构建/类型/样式
pnpm run build
pnpm run typecheck
pnpm run check:styles

# 7) 验收（无 binary 时真机项 SKIP）
BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar-p262/bin/bio-occt-sidecar \
  node docs/ui-mockups/real/p262-acceptance.mjs
```

实测结果：原生单测 **11/11**、交叉验证 **3/3**、HTTP 真机 **6/6**、
`packages/bio-occt-native` 单测 **62/62**（无 binary 时 47 pass + 2 skipped）、
`native-surface-api.test.ts` **21/21**；`pnpm run build` / `typecheck` /
`check:styles` 均为 0；验收 **28/28**（无 binary 时 15 项纯检查通过、13 项显式
SKIP），日志见 `p262-verify-log.txt`。

## 9. 提交

- `feat(native)：sidecar 三角网格→多面 B-Rep（MeshToNURBS 最小路径）（P262）`
- `feat(demo)：原生 MeshToNURBS 客户端/最小 HTTP 与真机交叉验证（P262）`
- `test(p262)：可行性验收、实测报告与体积/限制结论（P262）`
