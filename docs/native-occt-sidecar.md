# 原生 OCCT sidecar（K2 → K3）

> 状态：**K2 最小闭环已在 `/tmp` 真机构建并验证**（OCCT 7.9.1 + GCC 11.4，
> 本机 16 核）。K3 已在其上接出**完整 `SolidKernel` 核心**（body 构造/布尔/
> 变换/网格/查询/BREP·STL IO/dispose）以及控制网/未修剪面，见
> [native-occt-k3.md](native-occt-k3.md) 与
> [p263-native-solid-kernel.md](archive/deliveries/p263-native-solid-kernel.md)；本页写清 sidecar
> 交付了什么、怎么复现、协议是什么、许可边界在哪。

- 代码：`native/occt-sidecar/**`（C++ sidecar）+
  `packages/bio-occt-native/**`（Node 协议/客户端）
- 构建脚本：`native/occt-sidecar/scripts/build-occt-minimal.sh`、
  `scripts/build-sidecar.sh`
- 容器：`native/occt-sidecar/Dockerfile`
- 关联：ADR-0054（wasm 优先、原生按需）、K1 的
  `examples/bio-demo-web/src/solid-native.ts` / `solid-runtime.ts`

---

## 1. K2 交付范围（以及明确的非目标）

| 能力 | K2 | 说明 |
|---|---|---|
| sidecar 长驻进程 + NDJSON 握手 | ✅ | `handshake` 返回 protocolVersion / occtVersion / capabilities / limits |
| session 生命周期 | ✅ | `createSession` / `disposeSession`；句柄留在进程内 |
| 箱 / 球 网格化 | ✅ | 精确面积/体积（GProp）、包围盒（BRepBndLib）、三角形网格 |
| 整箱倒圆角 | ✅ | `BRepFilletAPI_MakeFillet`（验证 TKFillet 链接） |
| B 样条控制网读 / 改 | ✅ | `createBsplineSurface` / `readSurfaceControlNet` / `setSurfacePole` |
| 未修剪面重建 | ✅ | `BRepBuilderAPI_MakeFace(surface, tol)`，返回面积/包围盒/网格 |
| 超时 / 崩溃 / 重启 | ✅ | 客户端超时杀进程；崩溃后在途请求拒绝、下一条调用自动 spawn |
| **K3 body 构造** | ✅ | `createBody`：箱 / 球 / 柱 / 锥，精确质量属性 |
| **K3 布尔 / 变换 / 网格 / 查询** | ✅ | `booleanBody` / `transformBody` / `tessellateBody` / `queryBody` |
| **K3 IO / dispose** | ✅ | `importBody`/`exportBody`（BREP、STL）+ `disposeBody` |
| STEP/IGES | ❌ | 最小构建未编 DataExchange；握手逐项 false，方法明确报 `sidecar-unsupported-format` |
| 曲线编辑 / 通用 B-rep 编辑 | ❌ | 未绑定；wasm 后端可用 |
| **面级 Untrim（P307）** | ✅ | `untrimBrepFace`：取面底层 B 样条曲面按自然参数域重建，单面替换并尽量缝合；解析面/已未修剪明确拒绝 |

K2/K3 的边界原则：**不返回"接口全有但每个方法假成功"的内核**。sidecar 的
`capabilities` 逐项声明；客户端与工厂在能力缺失时明确失败。

---

## 2. 实测构建（2026-11-30，本机）

环境：Ubuntu 22.04、GCC 11.4、CMake 3.22、16 核 / 31 GB、仅用 `/tmp`。

| 步骤 | 结果 |
|---|---|
| 系统 OCCT 探测 | ❌ 没有：`pkg-config` 无 `occt`、`/usr/include/opencascade` 不存在、无 sudo 可装包 |
| 下载 OCCT 7.9.1 源码（GitHub codeload） | 34 s / 47 MB（sha256 `de442298…a45df`） |
| 配置最小构建 | 4 s |
| 编译（`-j16`，Release 共享库） | **9 min 28 s**（用仓库脚本在全新 `/tmp/occt-repro` 复现：**594 s**） |
| 安装体积 | **66 MB**（`lib` 40 MB + `include` 22 MB） |
| 构建目录 / 源码目录 | 242 MB / 299 MB |
| sidecar 二进制 | **331 KB**（K2）/ **538 KB**（K3 加 body/查询/IO 后，8 个 body 方法；仍只动态链接 14 个 TK 库，没有 DataExchange） |

构建配置（`scripts/build-occt-minimal.sh`）：

- 构建模块：Foundation、ModelingData、ModelingAlgorithms（含 TKFillet、
  TKMesh、TKBO、TKOffset）；
- 关闭：Visualization、DataExchange（STEP/IGES）、ApplicationFramework、
  Draw、DETools；
- 关闭可选依赖：Tcl/Tk、FreeType、TBB、Xlib、OpenGL、FFmpeg、FreeImage、
  RapidJSON。

> 结论：**源码构建可行**，9.5 分钟能拿到可跑的最小 OCCT；不需要系统包。
> 计划里"如果构建超过代理时间就只交骨架"的分支没有触发。

### 2.1 快速构建

```bash
# 1) 最小 OCCT（默认 /tmp/occt/install；不写系统目录）
native/occt-sidecar/scripts/build-occt-minimal.sh

# 2) sidecar（默认安装到 /tmp/bio-occt-sidecar）
native/occt-sidecar/scripts/build-sidecar.sh

# 3) 真机测试（只有设置了 BIO_OCCT_NATIVE_BIN 才不 skip）
BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar/bin/bio-occt-sidecar \
  node --test packages/bio-occt-native/src/native.integration.test.ts
```

Docker（构建阶段会下载 OCCT 源码，需要网络）：

```bash
docker build -f native/occt-sidecar/Dockerfile -t bio-occt-sidecar .
```

发布打包（K4：清单/校验和/tar.gz/zip，一条命令复用或重建上面两步）：

```bash
node native/occt-sidecar/scripts/package-sidecar.mjs --version 0.1.0
```

产物布局、`MANIFEST.json`、运行时发现顺序与 npm 发布边界见
[native-occt-packaging.md](native-occt-packaging.md)。

---

## 3. 线协议（NDJSON，protocolVersion = 1）

一个进程长驻；stdin/stdout **一行一条 JSON**。stdout 只走协议，日志/异常
走 stderr 或 `error` 响应。**不监听任何端口**。

```text
客户端 ──{"id":1,"method":"handshake","params":{}}──────────────▶ sidecar
客户端 ◀──{"id":1,"ok":true,"result":{"protocolVersion":1,…}}───── sidecar
```

响应只有两种：

```json
{"id": 1, "ok": true,  "result": { }}
{"id": 1, "ok": false, "error": {"code": "sidecar-session-not-found", "message": "…"}}
```

### 3.1 方法

| method | params | result |
|---|---|---|
| `handshake` | `{}` | `{protocolVersion, occtVersion, pid, build, capabilities, limits}` |
| `shutdown` | `{}` | `{ok:true}`，随后进程退出 |
| `createSession` | `{}` | `{sessionId}` |
| `disposeSession` | `{sessionId}` | `{disposed}`（不存在返回 false） |
| `disposeSurface` | `{sessionId, surfaceId}` | `{disposed}`（P322；不存在返回 false） |
| `disposeShape` | `{sessionId, shapeId}` | `{disposed}`（P322；释放 `face-N` 等 shape 句柄） |
| `status` | `{sessionId?}` | `{occtVersion, uptimeMs, sessions, shapes}` |
| `tessellateBox` | `{sessionId, size:[x,y,z], origin?, deflection?}` | 网格化结果 |
| `tessellateSphere` | `{sessionId, radius, center?, deflection?}` | 网格化结果 |
| `filletBox` | `{sessionId, size, radius, origin?, deflection?}` | 网格化结果 |
| `createBsplineSurface` | `{sessionId, poles[u][v], weights?[u][v], degreeU?, degreeV?}` | `{surfaceId, controlNet}` |
| `readSurfaceControlNet` | `{sessionId, surfaceId}` | `controlNet` |
| `setSurfacePole` | `{sessionId, surfaceId, u, v, point}` | 重建后的 `controlNet` |
| `rebuildFace` | `{sessionId, surfaceId, tolerance?, deflection?}` | 网格化结果 + `faceId` |
| `meshToBrep` | `{sessionId, mesh:{positions,indices}, mergeCoplanar?, tolerance?, deflection?}` | 多面 B-Rep 快照（P262，见 [p262-mesh-to-nurbs.md](archive/deliveries/p262-mesh-to-nurbs.md)） |
| `filletBrepEdges` | `{sessionId, bytesBase64, radius, edgeIndices?/edgeSelectors?/selectAll?, deflection?}` | 新 BRep 快照（P269，见 [p269-polysurface-fillet.md](archive/deliveries/p269-polysurface-fillet.md)） |
| `untrimBrepFace` | `{sessionId, bytesBase64, faceId, tolerance?, deflection?}` | 新 BRep 快照 + 目标面号/自然 UV 界/壳开闭（P307，见 [p307-face-untrim.md](archive/deliveries/p307-face-untrim.md)） |
| `blendBrepEdges` | `{sessionId, bytesBase64, continuity:'G1'\|'G2', radius\|radiusLaw, edgeIndices?/edgeSelectors?/selectAll?, angularTolerance?, deflection?}` | 边混接新 BRep 快照（P305，见 [p305-blend.md](archive/deliveries/p305-blend.md)） |
| `blendBrepSurfaces` | `{sessionId, bytesBase64, continuity:'G0'\|'G1', output:'shell'\|'face', edgeIndices?/edgeSelectors?（恰好 2 条）, tolerance?, deflection?}` | 面混接快照（P305，见 [p305-blend.md](archive/deliveries/p305-blend.md)） |
| `networkSurface` | `{sessionId, curves[2..4][points], uCount?, tolerance?, deflection?}` | B 样条面 BRep 快照（P274，见 [p274-network-surface.md](archive/deliveries/p274-network-surface.md)） |
| `matchSurface` | `{sessionId, source, target, sourceSide, targetSide, continuity, samples?, deflection?}` | 匹配后的极点/快照/实测偏差（P306，见 [p306-match-srf.md](archive/deliveries/p306-match-srf.md)） |
| `createBody` | `{sessionId, kind, size, position?}` | `{bodyId, faceCount, mass}`（K3） |
| `booleanBody` | `{sessionId, op, a, b}` | `{bodyId, faceCount, mass}`（K3） |
| `transformBody` | `{sessionId, bodyId, translate?, rotate?, scale?}` | `{bodyId, faceCount, mass}`（K3） |
| `tessellateBody` | `{sessionId, bodyId, deflection?, angle?}` | 网格化结果 + `bodyId` + `edges`（K3） |
| `queryBody` | `{sessionId, bodyId, query}` | `{kind, mass\|bounds\|valid\|hit}`（K3） |
| `disposeBody` | `{sessionId, bodyId}` | `{disposed}`（K3） |
| `importBody` | `{sessionId, format:'brep', bytesBase64}` | `{bodyId, faceCount, mass}`（K3） |
| `exportBody` | `{sessionId, bodyId, format:'brep'\|'stl', maxTriangles?}` | `{bytesBase64, byteLength, filename}`（K3） |
| `importBrepJson` | `{spec:{faces:[…], unitScale?, tolerance?, sewTolerance?}, deflection?, angle?, maxTriangles?, shapeId?}` | 精确 B-Rep 快照 + 拓扑/网格/warnings（P362，见 §3.2；别名 `import-brep-json`） |

`mass` 是 GProp 精确积分（volume/area/centroid/bounds，可选 9 项惯性）；
`queryBody` 的 ray 只取沿归一化方向参数 `>= 0` 的朝前命中。body 句柄是
`body-N`，与 `shape-N` 分开命名空间。

网格化结果：

```json
{
  "shapeId": "shape-1",
  "faceCount": 6,
  "triangleCount": 12,
  "mesh": {
    "positions": [x0,y0,z0, …],
    "normals": [nx0,ny0,nz0, …],
    "indices": [i0,i1,i2, …],
    "faceOfTriangle": [0, 0, …]
  },
  "bounds": {"min": [x,y,z], "max": [x,y,z]},
  "area": 52.0,
  "volume": 24.0
}
```

`controlNet`（0 基 `poles[u][v]`）：

```json
{
  "surfaceId": "surface-1",
  "degreeU": 3, "degreeV": 3,
  "poles": [[[x,y,z], …], …],
  "weights": null,
  "rational": false,
  "knotsU": [0, 1], "knotsV": [0, 1],
  "multiplicitiesU": [4, 4], "multiplicitiesV": [4, 4],
  "periodic": false
}
```

### 3.2 `importBrepJson`（3dm Brep → polysurface，P362）

`3dm-sidecar --breps` 把 `ON_Brep` 的精确曲面/trim 写成 JSON，本方法把它
重建为 OCCT `TopoDS_Shape`，然后缝合（尽量 `MakeSolid`）、三角化，返回可直接
落成文档 `polysurface` 的快照。**不建 session/句柄**：结果由调用方持久化。

输入（坐标是**源文件单位**；`unitScale` 在最后统一缩放到米）：

```json
{
  "unitScale": 0.001,
  "tolerance": 1e-6,
  "sewTolerance": 1e-4,
  "faces": [{
    "surface": {"kind": "plane", "origin": [0,0,0], "normal": [0,0,1], "xAxis": [1,0,0]},
    "orientation": "forward",
    "tolerance": 1e-6,
    "loops": [{
      "kind": "outer",
      "trims": [{
        "curve2d": {"kind":"bspline","degree":1,"poles":[[0,0],[1,0]],
                    "knots":[0,1],"multiplicities":[2,2],"domain":[0,1],"reversed":false},
        "edge3d":  {"kind":"line","start":[0,0,0],"end":[1,0,0]},
        "start": [0,0,0], "end": [1,0,0], "tolerance": 1e-6
      }]
    }]
  }]
}
```

曲面 `kind` 与参数（全部为**精确**表达，不做拟合）：

| kind | 字段 | OCCT 构造 |
|---|---|---|
| `plane` | `origin, normal, xAxis?` | `Geom_Plane(gp_Ax3)` |
| `cylinder` | `origin, axis, xAxis?, radius` | `Geom_CylindricalSurface`（u=角度、v=轴向） |
| `cone` | `apex, axis, xAxis?, radius, halfAngle` | `Geom_ConicalSurface`（apex 为原点） |
| `sphere` | `center, axis, xAxis?, radius` | `Geom_SphericalSurface` |
| `torus` | `center, axis, xAxis?, majorRadius, minorRadius` | `Geom_ToroidalSurface` |
| `revolution` | `curve, axis{origin,direction}` | `Geom_SurfaceOfRevolution`（整周） |
| `extrusion` | `profile, vector` | `Geom_SurfaceOfLinearExtrusion`（纯平移） |
| `bspline` | `degreeU/degreeV, poles[u][v], weights?, knotsU/V + multiplicitiesU/V?` | `Geom_BSplineSurface`（两端重数 +1 后与 OCCT 结点约定一致） |

2D/3D 曲线支持 `line` 与 `bspline`（含 rational `weights`、`domain`、`reversed`）；
`domain` 是**源参数域**，`reversed` 表示 proxy 与基曲线反向。`edge3d` 可省略
（奇异 trim）：此时按 pcurve 在曲面上求值/插值。`start`/`end` 是 loop 方向的
顶点，缺省时取 3D 边端点。

输出：

```json
{
  "ok": true, "shapeId": "brep-import",
  "brepBase64": "…", "byteLength": 9473,
  "inputFaceCount": 6, "faceCount": 6, "edgeCount": 12, "vertexCount": 8,
  "solid": false, "closed": true, "freeEdgeCount": 0, "nonManifoldEdgeCount": 0,
  "valid": true, "area": 588.96,
  "bounds": {"min":[…], "max":[…]},
  "mesh": {"positions":[…], "normals":[…], "indices":[…], "faceOfTriangle":[…]},
  "topology": {
    "faceCount": 6, "edgeCount": 12,
    "faces": [{"index":0, "area":4.8, "triangleCount":2}, …],
    "edges": [{"index":0, "length":19.685, "points":[x,y,z,…], "faceIndices":[0,1]}, …]
  },
  "warnings": ["face[3] 已跳过：…"]
}
```

失败策略：**逐面**构建。不能精确表达/重建失败的面写进 `warnings` 并继续；
全部面失败才返回 `sidecar-import-failed`。本版明确不支持/会失败的情况：

- **periodic NURBS**（曲面/曲线）→ warning，跳过该面；
- **SumSurface/OffsetSurface**：只有 `GetNurbForm` 返回 1（locus 与参数化都精确）
  才接受；返回 2 时逐点验证参数化，不一致就跳过；
- **revolution 非整周**、**extrusion 扭转/变截面**（两端 profile 朝向不同）→ 跳过；
- **缝合会丢 pcurve**：缝合后按 3D 边投影重建；闭合曲面的 seam（u=0 / u=2π）
  可能因此不精确，失败面会回退为未缝合的 face 复合体并写 warning；
- `MakeSolid` 会尝试，但内存形状的 `BRepCheck` 可能因 pcurve 表示不判 valid；
  此时**保留 valid 的闭合壳**（`solid=false`），不伪造实体。

`unitScale` 缩放几何但不缩放 OCCT 内部 tolerance（来自源文件的容差按源单位，
偏严不影响显示）；`maxTriangles` 超限直接报错，不返回半套网格。

#### 真机验收（2026-12-05，`BIO_3DM_MAX_BREPS=50`）

| 项目 | 数字 |
|---|---|
| 3dm sidecar 提取 50 个 Brep | 5.23 s / 329 面 / 2.56 MB JSON / RSS 429 MB |
| OCCT 50 次转换 | 4.04 s / RSS 29.4 MB |
| 成功 / 失败 | **46 / 4**；17,137 三角形；BRep 快照共 546,779 B |
| 单 Brep 平均 | 80.8 ms（46 个成功的平均 87.8 ms） |
| 端到端 206 MiB 导入 | 10.42 s；文档 1,980 对象（1,934 + 46 polysurface） |
| `--breps` 关闭 | 文档 1,934 对象、`skippedByKind.Brep=30552`（旧数字不变） |

4 个失败面组合（第 3/193/206/226 个 Brep）都是"NURBS 面 pcurve 重建/缝合后
无法三角化"，如实跳过。最小真机（2 个 Brep 长方体）两个 polysurface 均
`valid=true`、`solid=true`、12 三角形，面积 108/94 m² 与解析值一致：

本机验收截图（`docs/ui-mockups/real/` 下的 `*.png` 按仓库约定不入库，仅本机
保留）：`p362-brep-polysurface-scene.png`（modeling 视口渲染两个 polysurface）+
`p362-brep-polysurface-selected.png`（属性面板「6 面 12 边 / 封闭实体 是 /
BRep 有效 是」）。数字与步骤见
[`ui-mockups/real/p362-verify-log.txt`](ui-mockups/real/p362-verify-log.txt)。

### 3.3 错误码

| code | 语义 |
|---|---|
| `sidecar-handshake-required` | 未 handshake 就调其它方法 |
| `sidecar-session-not-found` | session 不存在/已随重启失效 |
| `sidecar-shape-not-found` | surface / shape / body 不存在 |
| `sidecar-invalid-parameter` | 参数类型/范围错 |
| `sidecar-limit-exceeded` | 超过上限（session/形状/三角形/行长度） |
| `sidecar-operation-failed` | OCCT 计算失败 |
| `sidecar-import-failed` | BREP 文本读取失败（损坏/不是该格式） |
| `sidecar-export-failed` | BREP/STL 写出失败 |
| `sidecar-unsupported-format` | 该构建没编这个格式（STEP/IGES 需要 DataExchange） |
| `sidecar-protocol-invalid` | 入站行不是合法协议 |
| `sidecar-internal-error` | 未预期异常 |
| `sidecar-missing` / `sidecar-start-failed` / `sidecar-crashed` / `sidecar-timeout` | 客户端侧传输错误（不来自 sidecar 响应） |

### 3.4 资源上限

| 限制 | 值 |
|---|---|
| session 数 | 16 |
| 每个 session 形状 / 曲面 / body | 256 / 256 / 256 |
| 网格三角形 | 5,000,000 |
| MeshToNURBS 输入三角 | 10,000（P262；逐三角建面，BRep 约 1 KB/三角） |
| body 导入字节（协议，`importBody` 解码前） | 16 MiB（与 BRep 编辑同口径；客户端 `NATIVE_BODY_IMPORT_MAX_BYTES` 32 MiB 只是更宽的预检） |
| STL 导出三角形 | 900,000（P322；二进制每三角 50 B，base64 后约 60 M 字符，留给 64 Mi 单行） |
| 极点网格 | 64 × 64 |
| 单行 | 64 MiB（P322：超长行按有界读取丢弃到行尾，不会先读爆内存） |

---

## 4. Node 客户端

`packages/bio-occt-native`：

```ts
import { NativeOcctSidecar, probeNativeSidecar } from '@building-in-one/bio-occt-native'

const probe = await probeNativeSidecar('/opt/bio-occt/bin/bio-occt-sidecar')
if (!probe.ok) throw new Error(probe.reason)

const client = new NativeOcctSidecar({ binPath: '/opt/bio-occt/bin/bio-occt-sidecar' })
const handshake = await client.start()
const sessionId = await client.createSession()
const box = await client.tessellateBox(sessionId, { size: [2, 3, 4] }) // area=52, volume=24
const surface = await client.createBsplineSurface(sessionId, { poles })
const changed = await client.setSurfacePole(sessionId, surface.surfaceId, 1, 2, [1, 2, 3])
const face = await client.rebuildFace(sessionId, surface.surfaceId)
await client.close()
```

语义：

- **串行调用**：一条 Promise 队列，与 wasm 客户端一致（OCCT 非线程安全）；
- **超时 = 杀进程**：OCCT 同步段无法协作取消；超时后进程终止，**旧 session
  全部失效**，下一条调用自动 spawn + 重新握手；
- **崩溃自动重启**：进程退出时在途请求以 `sidecar-crashed` 拒绝；不缓存失败；
- **`generation`**：每次 spawn +1，测试/诊断用它确认发生过重启；
- **生命周期状态机（P322）**：`idle → starting → running → closing → closed`。
  `close()` 在同步入口置位并取消在途握手（杀掉刚启动的进程，不留孤儿）；
  `restart()` 与 `close()` 串行，不会出现"close 已返回、restart 又 spawn"的
  竞态。可以用 `client.state` 观察当前状态；
- **单句柄回收（P322）**：`disposeSurface(sessionId, surfaceId)` /
  `disposeShape(sessionId, shapeId)` 释放单个句柄（幂等），不必为了回收
  `rebuildFace` 的 `face-N` 而丢弃整个 session。

### 4.1 与 K1 运行时选择对接

`examples/bio-demo-web/src/solid-native.ts` 的默认探测已从"写死 K2 未实现"
换成真实 `probeNativeSidecar`：

- `BIO_GEOMETRY_RUNTIME=auto`（缺省）：sidecar 只有最小几何
  （`contract:'minimal'`）时**继续用 wasm**，原因写进启动日志——不把 demo
  切到一个还跑不了完整 `SolidKernel` 的后端；
- `BIO_GEOMETRY_RUNTIME=native`：尊重显式配置，选 native 工厂；
  `create()` 在握手后仍以 `geometry-native-unavailable` 拒绝，并说明
  "完整 SolidKernel 在 K3"（不返回空壳内核）；
- `BIO_GEOMETRY_RUNTIME=wasm`：不探测原生。

---

## 5. 安全边界

- 只走 **stdio**，不 bind 端口、不读网络；spawn 不经过 shell
  （`shell: false`）；
- 可执行路径只来自部署方控制的 `BIO_OCCT_NATIVE_BIN`，不拼用户输入；
- 入站行严格校验 + 单行 64 MiB 上限；超长行由**有界读取器**丢弃到行尾
  （不会先把整行读进内存）；参数范围、session/形状/三角形/极点上限在进入
  OCCT 前判掉；
- BRep 入参在 **base64 解码前**按编码长度上界判 16 MiB；STL 导出三角形
  按 64 Mi 单行反推为 900,000（`exportBody.maxTriangles` 只能更低）；
- 已知限制：`deflection` 没有下限，极小值会在三角数检查之前让 BRepMesh 先
  消耗大量内存；客户端默认不传 `deflection`。见
  [p322-io-resource-limits.md](archive/deliveries/p322-io-resource-limits.md) §4。
- K2 不解析 STEP/IGES/STL 等外部文件（没有文件解析攻击面）；
- 进程以非 root 用户运行（Dockerfile），崩溃由父进程隔离/重启。

---

## 6. 许可与合规（OCCT LGPL-2.1 + exception）

- **OCCT 7.9.1**：LGPL-2.1 + 上游例外条款；sidecar **动态链接**共享库，
  不修改 OCCT 源码。构建脚本从 GitHub codeload 下载固定 tag，并校验
  sha256；仓库**不提交** OCCT 源码或二进制。
- **可替换库**：部署方可用自己的 OCCT 构建替换 `/opt/occt/lib`
  （`-DOpenCASCADE_DIR=…` 重新构建 sidecar），无需改 BiO 源码；安装
  RPATH 同时包含 `$ORIGIN/../lib` 与构建时 OCCT 路径。
- **许可全文**：分发 sidecar 产物时随附 OCCT 的 `LICENSE_LGPL_21.txt` /
  `OCCT_LGPL_EXCEPTION.txt`（来自上游仓库），并保留版权声明与源码获取
  方式（tag + 下载 URL + 构建脚本即完整配方）。
- **nlohmann/json 3.11.3**：MIT，单头文件 vendored 在
  `native/occt-sidecar/third_party/nlohmann/`（含 LICENSE.MIT）。
- 本仓库自身许可仍是 `MIT OR Apache-2.0`；不把 OCCT 部分放进更严条款。
- 第三方清单：`THIRD_PARTY_LICENSES.md` §1 / §4.4。

---

## 7. 测试

```bash
# 无 native：协议/传输层（fake sidecar），真机 suite 明确 skipped
node --test packages/bio-occt-native/src/*.test.ts

# 有 native：额外 8 条真机测试
BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar/bin/bio-occt-sidecar \
  node --test packages/bio-occt-native/src/native.integration.test.ts
```

覆盖：

| 层 | 测试 | 数量 |
|---|---|---|
| 协议校验 | 请求/响应/握手/网格/控制网的畸形输入 | 14 |
| 传输/生命周期 | 启动、握手、session、超时杀进程、崩溃重启、协议错误、关闭 | 13 |
| 真机（有 binary 才跑） | handshake、box、sphere、fillet、控制网读写、未修剪面、崩溃重启、幂等 dispose | 8 |
| K1 工厂/运行时 | 默认探测、auto 回退、native 不静默回退 | 20 |
| K4 打包/发现（纯函数） | 清单/校验和/体积/兼容性 + 候选发现/版本闸门 | 57 |

K4 的打包与运行时发现测试（`packaging.test.ts` 31 条 + `discovery.test.ts`
26 条）不需要 native binary，也不写文件；见
[native-occt-packaging.md](native-occt-packaging.md) §8。

K3 另加 **21 条适配替身测试**（`kernel.test.ts`：能力推导、status、控制网、
未修剪面、body 能力闸门/参数/LOD/IO/dispose、错误映射、关闭幂等）与
**11 条真机测试**（`kernel.integration.test.ts`：body 构造/布尔/变换/网格/
查询/BREP·STL IO/拒绝 STEP·IGES/控制网回归）；有 binary 时一起跑，无 binary
时真机部分明确 skipped。详见 [native-occt-k3.md](native-occt-k3.md)。

无 native 时真机 suite 会打印 **`﹣ … (skipped) # 未设置 BIO_OCCT_NATIVE_BIN…`**
并在摘要里计为 skipped，**不是**"跳过即通过"。

---

## 8. K3 已做 / 后续待办

K3 已完成（见 [native-occt-k3.md](native-occt-k3.md)）：

- 控制网接入 `GeoSurfaceControlNetKernel`（`surfaceControlNet`），
  未修剪面重建/网格化接入 `untrimGeoSurface`（限定自然参数域）；
- **完整 `SolidKernel` 核心**：body 建（箱/球/柱/锥）、布尔、变换、网格化、
  查询（mass/bbox/valid/ray）、BREP/STL IO、dispose；旧 sidecar 缺能力时明确
  拒绝；
- STEP/IGES 因最小构建未编 DataExchange 逐项 false，方法报
  `sidecar-unsupported-format`；
- `nativeKernelCapabilities()` 按实际绑定传值，默认 false。

K4 的**打包/发布闭环**（可复现归档、清单/校验和、运行时发现、npm 边界、
许可随附）已完成，见 [native-occt-packaging.md](native-occt-packaging.md)。
下面这些是**能力层**的后续项（当前不在任何后端实现），与本轮打包无关：

1. `GeoCurveKernel` / `GeoSurfaceKernel` / `GeoBrepKernel`（曲线/曲面构造、
   圆角/抽壳/修剪/缝合等 B-rep 编辑）；
2. STEP/IGES 导入导出（重新打开 DataExchange 模块，体积/许可再评估）、
   真正的 trimmed face 重建/untrim 历史；
3. 大装配/并行（TBB）与内存预算；
4. 长驻 sidecar 的 session 持久化/回收（当前进程级生命周期）；
5. 把 native 完整内核接进 demo `/api/solid/*`（`SolidKernelClient` 形状）。
