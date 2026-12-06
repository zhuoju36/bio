# 原生 3dm sidecar（C++ / OpenNURBS）

用 **McNeel openNURBS**（官方 C++ 库，宽松许可）直接读 `.3dm`，逐行输出与
Python 版**同一份 NDJSON**（protocol 1），交给 `@building-in-one/bio-3dm-native`
映射成 `ArchDocument`。

- 首选后端：`3dm-sidecar <file.3dm>`（本目录，C++）；
- 回退后端：`tools/rhino3dm-sidecar/import_3dm.py`（Python `rhino3dm`，开发机
  没构建二进制时用）；
- 两者协议一致，客户端不需要分支；`stats.backend` 标明实际用了哪个。

## 为什么换成 C++

Python `rhino3dm` 每读一个对象都要建一个 Python 包装对象；大文件的时间与 RSS
都花在绑定层。C++ 直接遍历 OpenNURBS 对象表、自己序列化 NDJSON，同一台机器
（16 核 / 31 GB，Ubuntu 22.04）实测：

| 文件 | Python `rhino3dm` | C++ / OpenNURBS（本目录） |
|---|---|---|
| 206 MiB（32,158 对象 / 1,270 可导入） | 11.5 s，RSS 476 MB（`elapsedMs=11338`） | **4.6 s，RSS 429 MB**（`elapsedMs=4352`） |
| 1.73 GiB（113,988 对象 / 4,908 可导入） | 68.5 s，RSS 3.50 GB（`elapsedMs=66168`） | **37.9 s，RSS 3.37 GB**（`elapsedMs=35201`） |

两侧对象数、kinds 计数、`skippedByKind`、图层数、单位**完全一致**（206 MiB
文件逐对象几何值对拍 0 差异；1.73 GiB 只比计数，因为逐值比较要再建一份 Node
文档）。详细的 HTTP 端到端验收数字见文末。

## 构建

### 前置条件

- CMake ≥ 3.16
- git（拉取 OpenNURBS）
- C++17 编译器（g++ / clang++）
- 网络可达 `https://github.com/mcneel/opennurbs`（或自备源码，见下）

Ubuntu：`sudo apt install build-essential cmake git`。

### 一键构建（推荐）

```bash
tools/3dm-sidecar/build.sh
# 产物：tools/3dm-sidecar/build/cmake/3dm-sidecar
```

脚本行为：

1. 若 `build/third_party/opennurbs` 不存在，`git clone --depth 1 --branch
   v8.35.26251.13001 https://github.com/mcneel/opennurbs.git` 到该目录；
2. `cmake -S tools/3dm-sidecar -B build/cmake -DCMAKE_BUILD_TYPE=Release
   -DBIO_3DM_OPENNURBS_SOURCE_DIR=...`；
3. `cmake --build ... --target 3dm-sidecar -j`；
4. 打印可执行文件路径与 `BIO_3DM_NATIVE_BIN` 用法。

**失败不伪造成功**：网络不可达 / 编译失败时脚本以非 0 退出并打印原因与替代
方案（自备源码、或继续用 Python 回退）。`build/` 整个被 `.gitignore` 忽略，
第三方源码与二进制都不入库。

```bash
tools/3dm-sidecar/build.sh --clean   # 删 build/ 重建
JOBS=8 tools/3dm-sidecar/build.sh    # 控制并发
OPENNURBS_TAG=v8.35.26251.13001 tools/3dm-sidecar/build.sh
```

### 手动 CMake（等价）

```bash
# 方式 A：已经 clone 好 OpenNURBS，直接指过去（不重复下载）
cmake -S tools/3dm-sidecar -B /tmp/bio-3dm-build \
  -DCMAKE_BUILD_TYPE=Release \
  -DBIO_3DM_OPENNURBS_SOURCE_DIR=/path/to/opennurbs
cmake --build /tmp/bio-3dm-build --target 3dm-sidecar -j

# 方式 B：不传源码目录 → CMake FetchContent 从 GitHub 拉固定 tag
cmake -S tools/3dm-sidecar -B /tmp/bio-3dm-build -DCMAKE_BUILD_TYPE=Release
cmake --build /tmp/bio-3dm-build --target 3dm-sidecar -j
```

产物在构建目录根部：`/tmp/bio-3dm-build/3dm-sidecar`。

### 目录结构

```text
tools/3dm-sidecar/
├── CMakeLists.txt      # opennurbsStatic 静态链接；--start-group 解决与 zlib 的循环依赖
├── build.sh            # clone + cmake + build（不伪造成功）
├── .gitignore          # build/ 不入库
├── src/main.cpp        # OpenNURBS Begin/End、stdout 缓冲、退出码、读写模式分流
├── src/import.h/.cpp   # 读：header/object/done/error、单位/图层/几何分派
├── src/json_writer.*   # 流式 JSON：一行一写、最短往返数字、UTF-8 原样
├── src/json_parser.*   # 写回用：最小 JSON DOM 解析（带字节偏移错误）
├── src/write_brep.*    # 写回：JSON → ON_Brep → .3dm（--write-brep-json）
├── src/write_doc.*     # 写回：bio-arch JSON → 3dm（--write-doc，R5 数据级）
└── test/               # 写回集成测试：write-brep.sh / typed-curves.sh / r5-blocks.sh
```

## 线协议（与 Python 版一致，protocol 1）

调用：`3dm-sidecar <path>`；stdout 逐行 NDJSON；stderr 只写日志（当前不写）；
退出码 `0` 成功、`2` 读取/参数硬失败（stdout 已有一行 `error`）。

1. **header**（首行）

   ```json
   {"type":"header","protocol":1,"units":"mm","metersPerUnit":0.001,
    "objectCount":32158,
    "layers":[{"id":"<guid>","name":"结构","fullPath":"父::子","parentId":null,
               "color":"#FF0000","visible":true,"locked":false}]}
   ```

   `layers` 的数组下标就是对象 `layerIndex` 的取值。坐标一律是**文件单位**，
   换算到米由 Node 侧做（ArchDocument 只支持 `m`）。

### R3：类型化曲线（`--typed-curves`，默认开）

在**不改变**既有 NURBS 字段的前提下，给 Brep 的每条 2D/3D 曲线追加精确类型
参数；顶层椭圆直接输出 `kind:"ellipse"`（不再降级成样条）。`--no-typed-curves`
关闭后输出与 R2 逐字节一致（旧消费方/旧验收脚本用这个开关）。

```jsonc
// topology.curves[i] / trims[].curve2d / faces[].loops[].trims[].edge3d
{"kind":"bspline", …既有 NURBS 字段不变…,
 "curveType":"arc",                       // line/arc/circle/ellipse/polyline/bspline
 "typedCurve":{"center":[x,y,z],"normal":[…],"xAxis":[…],
               "radius":r,"startAngle":a0,"endAngle":a1}}
// 2D 曲线：点是 (u,v) 两元组，省略 normal（隐含 +Z）
```

| `curveType` | `typedCurve` 字段 |
|---|---|
| `line` | `start`, `end` |
| `arc` / `circle` | `center`, `normal`（2D 省略）, `xAxis`, `radius`, `startAngle`, `endAngle` |
| `ellipse` | `center`, `normal`（2D 省略）, `xAxis`（长轴方向）, `majorRadius`, `minorRadius`, `startAngle`, `endAngle` |
| `polyline` | `points`, `closed` |
| `bspline` | —（不写 `typedCurve`；自由 NURBS/椭圆弧/PolyCurve 都走这里） |

`topology.edges[]` 额外给 `typedDomain`：同一区间在**类型参数域**里的值（线段
`[0,1]`、弧/椭圆角度）。`domain` 仍是 NURBS 参数域——消费方用 typed 曲线时读
`typedDomain`，退回 NURBS 时读 `domain`。polyline 边不输出 `typedDomain`（闭合
点重复会让段号映射不可靠），消费方对它退回 NURBS。

判定原则：**宁缺毋滥**。`ON_Curve::IsEllipse` 只认圆，椭圆由 `ConicFromNurbs`
（有理二次结构 + 采样验证）反推；识别不了的曲线不写 `curveType`。

写回通道（`--write-brep-json`）同样接受类型化曲线：`kind:"line"|"polyline"|
"arc"|"circle"|"ellipse"` + 参数（平铺或放在 `typedCurve` 里都行），sidecar 用
精确的有理二次/一次 NURBS 重建。edge/trim 的 `domain` 若是类型参数域，会按
`t_nurbs = s·scale + offset` 换算到重建出的 NURBS 参数域（线段 `[0,1]`、圆锥
曲线按分段扫角）。

性能（同一台机器，Release）：

| 输入 | 关闭 typed | 开启 typed | 差异 |
|---|---|---|---|
| 206 MiB 文件 `--breps --breps-topology --breps-limit 50` | 3,399,476 B；4.13 / 4.23 s；RSS 429 MB | 4,100,597 B；4.26 / 4.11 s；RSS 429 MB | +701,121 B（+20.6%）；耗时在噪声内；RSS 相同 |
| geom-fuzz `surfaces.3dm`（24 个单面 Brep） | 210,751 B | 274,150 B | +63,399 B（+30.1%；曲线全是线，typed 元数据占比高） |
| geom-fuzz `curves.3dm`（240 条，含 ellipse ×40） | 127,322 B | 117,874 B | **−9,448 B（−7.4%）**：椭圆类型参数比“降级成 spline 的控制点”更短 |

类型化只多写少量标量/点字段，主要成本仍是 3dm 解析本身；输出体积取决于曲线
类型（全部是少量控制点的线时占比高，含椭圆时反而更小）。

2. **object**（每个可导入对象一行）

   ```json
   {"type":"object","kind":"polyline","id":"<guid>","index":3,"layerId":"<guid>",
    "layerIndex":0,"name":"...","color":"#00FF00","visible":false,"locked":true,
    "points":[[0,0,0],[1,0,0]],"closed":false}
   ```

   `kind` 取 `point` / `line` / `polyline` / `arc` / `spline` / `circle` /
   `mesh` / `extrusion`。字段与 Python 版逐字段一致：

   | kind | 字段（文件单位） |
   |---|---|
   | `point` | `point` |
   | `line` | `start`, `end` |
   | `polyline` | `points`, `closed` |
   | `arc` | `start`, `through`（中点）, `end` |
   | `spline` | `points`（控制点）, `closed` |
   | `circle` | `center`, `normal`（单位向量）, `radius` |
   | `mesh` | `positions`（扁平 x,y,z）, `indices`（每 3 个一三角）, `normals`（可 `null`） |
   | `extrusion` | `profile`（与曲线行同构的嵌套对象：`kind` + 上表对应字段）, `vector`（`pathEnd - pathStart`）, `cappedTop`, `cappedBottom`, `profileCount` |

   Extrusion 取外层轮廓（index 0）；`profile` 的曲线分类与普通曲线行**同一套**
   （PolyCurve 先转 NURBS）。Node 侧落成“轮廓曲线 + `extrude-surface`”两个
   文档对象，封盖/内层洞只告警、不伪造。

   NurbsCurve 的降级顺序与 Python 版相同：精确折线（`IsPolyline`）→ 精确圆
   （`IsArc` + `IsCircle`）→ 精确弧 → 控制点近似样条（Node 侧追加聚合告警）。

3. **done**（末行）

   ```json
   {"type":"done","warnings":[],
    "stats":{"objectCount":32158,"importedObjects":1602,"failedObjects":0,
             "skippedByKind":{"Brep":30552,"PolyCurve":4},
             "layerCount":67,"unitSystem":"m","elapsedMs":4352,
             "maxRssBytes":439529472}}
   ```

4. **error**（硬失败，写完后以非零码退出）

   ```json
   {"type":"error","code":"read-failed","message":"..."}
   ```

   `code`：`usage`（参数不对）、`read-failed`（不是 3dm/版本过新/损坏）。

### R5：块/实例、组、用户字符串、不透明用户数据

R5 起默认输出（`--no-blocks` / `--no-groups` / `--no-user-data` 可关）：

```jsonc
// header 加法字段：文档 user text；layers[i].userStrings 是图层用户字符串
{"type":"header",…,"userStrings":{"site":"r5"},
 "layers":[{…,"userStrings":{"discipline":"structure"}}]}

// 块定义：定义内几何复用 object 行形状；嵌套实例只写 definitionId
{"type":"block-definition","id":"<idef guid>","index":1,"name":"Widget",
 "description":"…","objectCount":2,"objects":[<object 行>,…],"skippedByKind":{…}}

// 组：成员是 3dm 对象 GUID；Node 侧在对象映射完成后组 id
{"type":"group","id":"<group guid>","index":1,"name":"Bracket",
 "memberCount":2,"memberIds":["<guid>","<guid>"]}

// object / instance-reference 行加法字段
{…,"userStrings":{"role":"edge"},
 "userData":[{"pluginId":"<uuid>","classId":"<uuid>","dataBase64":"…","archiveVersion":80}]}
{"type":"object","kind":"instance-reference","definitionId":"<idef guid>",
 "transform":[16 个数],"transformOrder":"row-major"}
```

- `ON_InstanceDefinition` → `block-definition`（名称/说明/内部对象/嵌套引用）；
  `ON_InstanceRef` → `instance-reference`（顶层与定义内同一形状）；变换按
  **行优先** 4×4 输出，由 Node 分解成 `insert/rotation/scale`。
- 组：`ON_Group` 本身不存成员，成员关系在对象属性的 group index 里；这里反查
  所有模型空间对象，块定义内部对象不参与组。
- 用户字符串：对象/图层/文档三级；`ON_UserStringList` 不再重复计成“用户数据”。
- 用户数据：只有 **未知类** `ON_UnknownUserData` 能安全保留原始字节（base64）；
  已知类只报告类名/数量并告警跳过（没有通用字节导出，不伪造）。
- `done.stats` 追加 `blockDefinitions` / `blockInstances` / `groups` /
  `userStrings` / `userDataOpaque` / `userDataUnsupported` /
  `blockDefinitionsFailed`。被跳过对象（如 Brep）上的元数据不计入，避免报告虚高。
- 兼容：Python 回退后端没有块输出；Node 侧不能把“Python 没有块”当成“文件没有块”。

写回 `--write-doc`（bio-arch JSON → 3dm）覆盖：

| 类别 | 支持 |
|---|---|
| 几何 | point / line / polyline / arc / ellipse / nurbs-curve / mesh |
| 块 | block-definition（含嵌套 block-instance）、顶层 block-instance（4×4 行优先或 insert/rotation/scale） |
| 元数据 | 图层/对象/文档 userStrings、未知类 userData（opaque，base64 原样） |
| 组 | 组表 + 对象属性 group index |
| 选择集 | 3dm 无存储：summary.selectionSets 计数 + warning N/A |
| 其它 | 曲面/B-Rep 走 `--write-brep-json`；其它 kind 写 warning 跳过，不伪造 |

```bash
3dm-sidecar --write-doc doc.json --out out.3dm [--units m]
3dm-sidecar out.3dm --no-blocks --no-groups --no-user-data   # 旧形状
bash tools/3dm-sidecar/test/r5-blocks.sh                     # 8 项验收
```

### Brep：默认聚合跳过，`--breps` 时输出精确描述（P362）

1.73 GiB 文件有 10 万+ 个 Brep；**默认**逐行输出会把“跳过”变成几十 MB 噪声，
所以 sidecar 只在 `done.stats.skippedByKind` 里按 Rhino 类型名聚合（`Brep` /
`PolyCurve` / `InstanceReference` / `InstanceDefinitionObject` / …），Node 侧
生成一条聚合 warning。这是本 sidecar 最重要的性能决定，默认行为保持不变。

```bash
3dm-sidecar model.3dm                       # 旧行为：Brep 全部跳过
3dm-sidecar model.3dm --breps --breps-limit 50
3dm-sidecar model.3dm --breps-limit 50     # 隐含 --breps
```

开启后每个 Brep 输出一行（坐标仍是**文件单位**）：

```json
{"type":"object","kind":"brep","id":"<guid>","index":1,"layerId":"…","layerIndex":25,
 "faces":[{"surface":{…},"orientation":"forward","loops":[{"kind":"outer",
   "trims":[{"curve2d":{…},"edge3d":{…},"start":[…],"end":[…],"tolerance":1e-6}]}]}],
 "warnings":["face[3] 已跳过：…"]}
```

映射规则（交给 `occt-sidecar` 的 `import-brep-json` 重建）：

| OpenNURBS | 输出 | 说明 |
|---|---|---|
| `ON_PlaneSurface` | `plane` | origin / normal / xAxis |
| `ON_NurbsSurface` | `bspline` | 控制网 + distinct 结点/重数；**periodic 不支持** |
| `ON_SumSurface` | `bspline` | `GetNurbForm` 返回 1（精确）才输出 |
| `ON_RevSurface` | `revolution` | 仅整周且参数域与 OCCT 一致 |
| `ON_Extrusion` | `extrusion` | 外轮廓 + 平移向量；扭转/变截面拒绝 |
| `ON_SurfaceProxy` | 代理曲面 | 转置参数化拒绝 |
| 其它 | `bspline`（rc=1） | `GetNurbForm` 返回 2 时逐点验证参数化，不一致拒绝 |

2D trim / 3D 边统一转 NURBS：`GetNurbForm` 返回 2（locus 精确、参数化不同）时
用 `GetNurbFormParameterFromCurveParameter` 把 proxy 域映射到 NURBS 参数域；
rc=0 的曲线该面记 warning 跳过——不输出近似几何。

`done.stats` 增加 `brepsEmitted / brepsFaces / brepsLimited / brepsFailed`：
Node 用 `brepsLimited` 区分“超过 `--breps-limit` 预算”和“读不出来”。
**206 MiB 文件**实测：`--breps-limit 50` → 50 个 Brep / 329 面 / 2.56 MB JSON、
5.0 s、RSS 440 MB（默认关闭时对象数与原有数字完全一致）。

#### 完整拓扑：`--breps-topology`（M1-A）

`--breps-topology` 在 Brep 行内**追加**一个可选 `topology` 对象，给出 ON_Brep
的全局索引表（surfaces/curves/vertices/edges/trims/loops/faces/shells/flags）。
它**默认关闭**，且隐含 `--breps`；不带该开关时 `--breps` 输出保持原样（对象行
逐字节不变，老验收脚本不用改）。旧消费方仍只读 `faces`。

```bash
3dm-sidecar model.3dm --breps-topology --breps-limit 20   # 隐含 --breps
```

同一 Brep 行内新增（结构见 `geom-rs/docs/schema.md` §6.4）：

```jsonc
"topology": {
  "surfaces": [ {surface…} ],                       // 与 faces[].surface 同构，按 m_S 去重
  "curves":   [ {curve…} ],                         // m_C3 的原始参数化（reversed=false）
  "vertices": [ {"point":[x,y,z],"tolerance":1e-6} ],
  "edges":    [ {"curve":0,"vertexStart":0,"vertexEnd":1,
                 "tolerance":1e-6,"domain":[t0,t1]} ],
  "trims":    [ {"curve2d":{…}|null,"curve3d":0|null,"edge":0,
                 "reversed":false,"tolerance":1e-6} ],
  "loops":    [ {"kind":"outer","trims":[0,1,2,3]} ],
  "faces":    [ {"surface":0,"loops":[0],"orientation":"forward"} ],
  "shells":   [ {"faces":[0,1,2],"closed":true} ],
  "flags":    {"closed":true,"solid":true,"periodicU":false,"periodicV":false}
}
```

语义约定（`geom-core` 按此消费/回写）：

- `topology.curves[]` 是 `m_C3` 的**原始参数化**（`reversed=false`，完整 NURBS
  参数域）；同一曲线可被多条 edge 以不同子区间共享，这是与旧
  `faces[].loops[].trims[].edge3d`（逐 trim 副本）最大的区别；
- `edges[].domain` 按 **edge 自身方向**排列：`[t0,t1]` 递增=边与曲线参数同向，
  递减=反向；`vertexStart/vertexEnd` 是 edge 方向上的起止顶点；
- `trims[].reversed` 是 ON_Brep 的 `m_bRev3d`（trim 相对 **edge 方向**）；
- `shells[]` 用“共享 edge 的 face 连通分量”计算；`closed` = 该壳没有裸边
  （每条边至少被 2 条 trim 使用）；
- `flags.closed` = 所有 shell 都 closed，`flags.solid` = `ON_Brep::IsSolid()`；
  两者不一致时以 `IsSolid()` 为准并写 warning。

**不猜、不半输出**：

- 只在 `faces` 的**所有**面都精确输出时才尝试 topology；任何面被跳过时整条
  Brep 仍按旧 `faces` 输出，并追加 `warnings: ["topology 未输出：…"]`；
- 退化 edge（没有 3D 曲线）、`ptonsrf` trim（既无 2D 曲线也无 edge）等无法用
  上述结构表达时，不输出 topology，写 warning；
- `ON_UNSET_VALUE` 容差（真实文件很常见）省略 `tolerance` 字段并写一条计数
  warning；消费方按 `1e-6` 缺省；
- ON_Brep 没有全局 `periodic` 标志。所有面曲面都非周期时输出
  `periodicU/V=false`；存在周期曲面时**省略**这两个字段并写 warning；
- 当前被拒的面/loop（slit、crvonsrf、周期 NURBS 曲面等）维持原行为。

`done.stats` 仅在开启 `--breps-topology` 时额外输出 `brepsTopology`（成功带
topology 的 Brep 数）；关闭时 done 行与原版一致。

**性能（1.73 GiB 文件，`--breps --breps-limit 20`，Release，同机对比）**：

| 模式 | 输出字节 | 墙钟（3 次中位） | 峰值 RSS | `brepsTopology` |
|---|---|---|---|---|
| `--breps`（旧） | 3,470,336 | 35.7 s | 3,295,672 KiB | — |
| `--breps --breps-topology` | 3,813,076 | 33.7 s | 3,295,816 KiB | 20 / 20 |

拓扑行使输出增大 **+342,740 B（+9.9%）**；解析 1.73 GiB 模型是主要成本，拓扑
序列化增量在耗时噪声内（3 次 35.7/36.3/34.3 s vs 39.9/33.7/32.9 s，中位反而
略低，视为持平）。**206 MiB 文件** `--breps-limit 50`：旧 2,559,859 B / 4.3 s，
带 topology 3,399,476 B / 5.1 s（50/50 个 Brep 带拓扑）；`--breps-limit 500`
时 500/500 带拓扑，输出 11.95 MB → 20.80 MB（+74%），耗时 5.4 s vs 4.8 s（噪声内）。

### 写回：`--write-brep-json`（M1-B1）

`--write-brep-json` 把中性 Brep JSON 重建为 `ON_Brep` 并写成 `.3dm`，闭合
`3dm --breps-topology → JSON → 3dm` 的 round-trip。它是**独立模式**（`main.cpp`
按参数分流）：`3dm-sidecar <file.3dm>` 与 `--breps` 的读路径/输出逐字节不变。

```bash
3dm-sidecar --write-brep-json <input.json|-> --out <file.3dm> \
  [--units m|mm|cm|dm|km|in|ft|yd|mi|μm|nm] [--tolerance 1e-6]
```

#### 输入

| 输入 | 说明 |
|---|---|
| sidecar `kind:"brep"` 行 | **必须带 `topology`**（`--breps-topology` 的输出）；旧 faces-only 行明确报错并提示需要 `--breps-topology` |
| `bio-geom` 文档 | `{"format":"bio-geom","version":1,"brep":{…}}`（geom-core M1-A 输出）；要求有 edges/vertices 的完整拓扑 |
| `-` | 从 stdin 读 |
| NDJSON | 每行一个 Brep；整份 sidecar 输出可直接管道（`header`/`done` 跳过，非 Brep `object` 行跳过并聚合 warning） |
| 多行 JSON | 第一行不是完整 JSON 时按“整份文档”解析（pretty-printed bio-geom） |

单位：`--units` 优先；否则若输入含 sidecar `header.units` 则沿用；否则 `m`。
容差：`--tolerance` 优先；否则 bio-geom 的 `brep.tolerance`；否则 `1e-6`。

输出是单个 `ONX_Model`：模型单位 + 绝对容差、默认图层 `Default`、每个 Brep
一个对象（`name` 取输入，缺省 `Brep N`；都放默认图层）。**失败不写半份文件**：
先写 `<out>.tmp-<pid>-<n>`，成功后 rename；失败删除临时文件并以 2 退出。

#### ON_Brep 重建映射

| JSON | ON_Brep | 说明 |
|---|---|---|
| `topology.surfaces` / `brep.surfaces` | `m_S` | plane / NURBS / revolution / extrusion |
| `topology.curves` / 被 edge 引用的 `brep.curves` | `m_C3` | sidecar 的 `bspline`；bio-geom 的 `nurbs` |
| trim 内联 `curve2d` / 被 `trim.curve2d` 引用的 `brep.curves` | `m_C2` | 必须 2D；ON_Brep 要求每条 trim 都有 `m_c2i >= 0` |
| `vertices` | `m_V` | 缺顶点时用边曲线端点补，写 warning |
| `edges` | `m_E` | `m_c3i`、`m_vi[2]`、容差、`ProxyCurveDomain` |
| `trims` | `m_T` | `m_c2i` / `m_ei` / `m_bRev3d` / 容差 |
| `loops` | `m_L` | `outer` 必须在 `faces[].loops[0]`（ON_Brep 约定） |
| `faces` | `m_F` | `m_si` / `m_li` / `m_bRev` |
| `shells` | —（3dm 不存 shell） | 由共享边自然恢复；写回后做连通性诊断 |

方向语义：

- **sidecar 行**：`topology.trims[].reversed` 就是 `m_bRev3d`（trim 相对
  **edge 方向**）；`edges[].domain` 递减表示 edge 与曲线参数方向相反。写回
  时 `edge.ProxyCurveDomain()` 用排序后的递增子区间；反向边调用
  `ON_CurveProxy::Reverse()` 后再把 this-domain 恢复成递增——与
  `ON_BrepEdge::Read` 读 3dm 时的状态一致。
- **bio-geom**：`Trim.reversed` 是相对**曲线参数方向**，写回时
  `m_bRev3d = trim.reversed XOR (edge.domain 递减)`；3D 曲线
  `reversed=true` 不在 M1-B1 范围（方向请用 `edge.domain`），会明确报错。
- `faces[].orientation`（sidecar）/ `faces[].reversed`（bio-geom）→ `m_bRev`。
- `trim.curve2d.reversed` → trim 的 2D proxy 方向，与 `m_bRev3d` 独立。

容差：`--tolerance` > `brep.tolerance` > `1e-6`；edge/vertex/trim 字段缺省时
用同一缺省。模型绝对容差取 `--tolerance`，否则第一个 bio-geom Brep 的
`tolerance`，否则 `1e-6`。

**有理曲线/曲面的坐标口径**（重要）：

- sidecar JSON 的 `poles` + `weights` 是 ON 的**齐次坐标 + 权重**
  （`WriteNurbsCurveJson` 直接写 `CV[]` 的 dim+1 分量）；
- `bio-geom` 的 `controlPoints` 是**欧氏坐标 + 独立 weights**（geom-core schema）；
- 写回按各自口径解释。bio-geom 转 sidecar JSON 时，有理控制点的数值表示会
  从欧氏变成齐次（几何一致）。

**平面参数域恢复**：JSON 的 plane surface 只有 origin/normal/xAxis，没有
`extents/domain`，而 2D trim 在 domain 空间。写回后用“trim 的 2D 起点 vs
对应 3D 顶点在平面轴上的投影”拟合仿射映射 `s = a·u + b`，把
`domain/extents` 设成同一映射。真实模型里约 20% 的平面面不是恒等映射
（`extents != domain`），不恢复会让 trim 与 3D 边错位。拟合残差超阈值时
明确失败，不猜。

旋转/挤出曲面同理：

- **旋转**：sidecar 只接受整周且 `m_t == m_angle` 的曲面，但 JSON 不存角度域
  起点；`u` 本身就是角度，求值不受起点影响。写回把 `m_angle/m_t` 平移到覆盖
  所有 trim 的 `u` 范围，几何不变。
- **挤出**：按 `profile` + `vector` 重建 `ON_Extrusion`（`SetPathAndUp` +
  `SetOuterProfile`），路径参数域 `[0, |vector|]`。若源曲面用了
  `m_t != [0,1]`（路径只占整条线的一段），v 参数无法从 JSON 恢复，会在自检
  阶段明确失败。

#### 写后自检

每个 Brep 写回后检查（任一硬性检查失败 → 非 0、不写文件）：

1. `m_S/m_C3/m_C2/m_V/m_E/m_T/m_L/m_F` 长度与输入计数一致；
2. `ON_Brep::IsValid()`；失败时把 `ON_TextLog` 的具体原因打到 stderr；
3. 每个 trim 的 2D 起点经曲面求值 vs 对应 3D 顶点；阈值按 trim/edge/vertex
   源容差给（真实模型的顶点只保证在容差内）；
4. `IsSolid()` 与输入 `flags.solid` 对比（不一致只 warning，以 `IsSolid()` 为准）；
5. `shells` 分组 vs 重建后的共享边连通分量（不一致只 warning）。

成功时 stdout 输出一行 `{"type":"write-done",…}`：`breps/faces/edges/trims/
surfaces/curves3d/curves2d/vertices/loops`、`isValid/isSolid/solidBreps`、
`tolerance`、`maxTrimSurfaceError`、`warnings`、`elapsedMs`、`fileBytes`；
warning 同时写 stderr。

#### 实测（Release，同机）

| 场景 | 输入 | 写回 | 3dm 大小 | 重读对拍 |
|---|---|---|---|---|
| fixture 单 Brep（10 面/48 trim/24 边/16 点） | 63,652 B Brep 行 | 6 ms / RSS 13 MB | 35,553 B | topology **0 差异**（1e-12）；`IsValid=true, IsSolid=true` |
| 206 MiB 文件 50 Brep | 3.3 MB NDJSON（含全部对象行） | ~141 ms / RSS 22 MB | 879,520 B | 50/50 深对拍 0 差异；`IsValid=true`；最大 trim→曲面残差 1.9e-3（源容差内） |
| 1.73 GiB 文件单 Brep | 3.0 MB NDJSON（另 5,839 个非 Brep 行被跳过） | ~53 ms / RSS 19 MB | 35,541 B | topology **0 差异**；与 fixture 是同一 Brep |
| 1.73 GiB 文件 20 Brep | 同上（20 个 Brep 行） | ~93 ms / RSS 22 MB | 374,241 B | 20/20 深对拍 0 差异 |

对拍口径：`topology` 逐字段比较，浮点绝对容差 `1e-12`；输入缺省的
tolerance 归一化为写回缺省 `1e-6`。二次写回（3dm → JSON → 3dm → JSON）同样
0 差异（测试脚本覆盖）；旋转（有理圆 + 闭合边 + seam trim）与挤出曲面也已用
fixture 验证。

### 流式与内存

- 对象行**边算边写**、逐行 `fflush`；不会把整份 NDJSON 攒在内存里；
- 单行可以很大（一个 Mesh 的顶点/索引），但内存上界是“当前行 + 模型”；
- 解析使用 `ONX_Model::Read`（与 Python 版同语义）：header 的 `objectCount` 是
  文件对象表总数，3dm 没有“先写总数”的区块，必须读完才知道。1.73 GiB 文件
  峰值 RSS 约 3.4 GB，是模型本身的两份精度顶点/索引，不是 NDJSON 副本。

### 数字与字符串口径

- 数字用 `std::to_chars` 的**最短往返**表示：与 Python `json.dumps` 的值等价，
  但不保证逐字节相同（例如 Python 写 `1000.0`、这里写 `1000`）；
- `NaN`/`Inf` 写成 `null` 而不是 Python 的 `NaN`：`NaN` 不是合法 JSON，会让
  Node 的整行解析失败；未知/退化坐标最多让单个对象被 Node 跳过；
- 字符串按 UTF-8 原样输出（图层名/对象名可以是中文），控制字符转义。

## Node 客户端集成

`packages/bio-3dm-native/src/sidecar.ts` 的发现顺序：

1. `BIO_3DM_NATIVE_BIN`（显式配置；不可用时**直接失败**，不静默回退）；
2. `tools/3dm-sidecar/build/{cmake,bin,}/3dm-sidecar`（本脚本产物）；
3. `PATH` 上的 `3dm-sidecar`；
4. 都没有 → `backend='auto'`（默认）回退 Python，并在 `warnings` 里写一条
   “已回退 Python rhino3dm …”，`stats.backend === 'python'`。

```ts
import { import3dmFromPath } from '@building-in-one/bio-3dm-native'

// 生产/验收：只认 C++，找不到就报错
const { document, warnings, stats } = await import3dmFromPath(path, {
  backend: 'native',
  binaryPath: '/opt/bio/bin/3dm-sidecar',
  timeoutMs: 300_000,
})
console.log(stats.backend) // 'native-cpp'
```

HTTP 路由 `POST /api/geo/import-3dm-path`（`examples/bio-demo-web/server.ts`，
本期不改）只把 `path` 传给 `import3dmFromPath`，因此二进制存在时自动走 C++；
响应里的 `stats.backend` / `stats.sidecarBinaryPath` 可用于确认。

> 已知接口细节：该路由在进入导入前仍用 `probeNative3dm()` 的 `pythonPath`
> 作为可用性判据（历史原因）。Python 未安装但二进制可用时它会先返回 503；
> 这是路由层的既有行为，不在本任务改动范围（约束：不改 `examples/**`）。

## 测试与验收

```bash
# 单测（不需要 Python / C++ 构建）：发现优先级、spawn、超时、退出码、协议
pnpm --filter @building-in-one/bio-3dm-native test

# 真实二进制 + 真实 3dm 对拍（需要先 build.sh 或 BIO_3DM_NATIVE_BIN）
BIO_3DM_NATIVE_BIN=tools/3dm-sidecar/build/cmake/3dm-sidecar \
  node --test packages/bio-3dm-native/src/native.integration.test.ts

# 1.73 GiB 对拍（两后端各 40–70 s）
BIO_3DM_NATIVE_BIN=... BIO_3DM_NATIVE_FULL_TEST=1 \
  node --test packages/bio-3dm-native/src/native.integration.test.ts

# 写回集成测试（需要 python3；找不到二进制时打印 SKIP 并 0 退出）
tools/3dm-sidecar/test/write-brep.sh
BIO_3DM_NATIVE_BIN=/path/to/3dm-sidecar tools/3dm-sidecar/test/write-brep.sh

# 手工跑一份文件
tools/3dm-sidecar/build/cmake/3dm-sidecar "/path/to/model.3dm" > /tmp/out.ndjson

# 手工写回 + 重读对拍
tools/3dm-sidecar/build/cmake/3dm-sidecar \
  --write-brep-json brep.json --out brep.3dm --units m
tools/3dm-sidecar/build/cmake/3dm-sidecar brep.3dm --breps-topology > brep.rt.ndjson
python3 tools/3dm-sidecar/test/compare_topology.py brep.json brep.rt.ndjson
```

### 真机验收记录（2026-12-05）

机器：16 核 / 31 GB / Ubuntu 22.04；对比对象为 Python 版
`tools/rhino3dm-sidecar/import_3dm.py`（rhino3dm 8.35.0）。

| 文件 | 后端 | 墙钟 | `elapsedMs` | 峰值 RSS | 对象数 | 可导入 | skippedByKind |
|---|---|---|---|---|---|---|---|
| 206 MiB | C++ | 4.5 s | 4504 | 439,517,184 B（429 MB） | 32,158 | 1,602（含 332 条 extrusion 行） | Brep 30,552 / PolyCurve 4 |
| 206 MiB | Python | 10.2 s | 10230 | 487,792,640 B（476 MB） | 32,158 | 1,602 | 同上（逐键一致） |
| 1.73 GiB | C++ | 36.4 s | 33718 | 3,374,739,456 B（3.37 GB） | 113,988 | 5,837（含 929 条 extrusion 行） | Brep 107,440 / InstanceDefinitionObject 515 / InstanceReference 141 / PolyCurve 45 / Surface 8 / DimLinear 1 / TextDot 1 |
| 1.73 GiB | Python | 74.3 s | 71054 | 3,505,029,120 B（3.50 GB） | 113,988 | 5,837 | 同上（逐键一致） |

对拍结论：

- 206 MiB：header **逐字节相同**；1,602 个对象行逐字段对拍（坐标容差 1e-7）
  **0 差异**；`skippedByKind` 完全一致；
- 1.73 GiB：`objectCount` / sidecar 级 `importedObjects` / `layerCount` /
  `skippedByKind` / kinds 计数完全一致（5,837 = 5,837；两侧 skipped 键值逐项
  相等）；
- 历史记录里的 Python “76.7 s / 4,901 对象”是 **Node 映射后**的数字：本次 HTTP
  端到端同样是 4,901——sidecar 输出 4,908 条对象行，其中 7 条直线两端点重合，
  被映射层按 `ArchDocument` 契约拒掉（`rejectedObjects=7`，与 Python 映射层
  行为相同）。两个数字都对，只是“sidecar 读出”与“写进文档”两个层。

**HTTP 端到端**（`BIO_PROFILE=modeling PORT=5699`，走已构建的 C++ 二进制；
`curl` 从请求发出到响应收完）：

| 文件 | HTTP | 总耗时 | sidecar `elapsedMs` | Node `elapsedMs` | `stats.backend` | `sidecarBinaryPath` | 写入文档对象 |
|---|---|---|---|---|---|---|---|
| 206 MiB | 200 | 7.36 s | 5,345 | 6,174 | `native-cpp` | `tools/3dm-sidecar/build/cmake/3dm-sidecar` | 1,934（332 个 extrude-surface） |
| 1.73 GiB | 200 | 45.17 s | 41,567 | 45,886 | `native-cpp` | 同上 | 6,700（900 个 extrude-surface；29 个开放轮廓跳过） |

两次验收都显式设置了 `BIO_3DM_NATIVE_BIN`（指向上面构建出的二进制）；响应里
`stats.backend='native-cpp'` 与 `sidecarBinaryPath` 明确标出了实际进程。

## 许可

- **openNURBS**：Robert McNeel & Associates 的宽松许可（`LICENSE` 随源码）。
  允许商业使用、修改、再分发与**静态链接**；义务是保留版权/许可文本、不得
  暗示 McNeel 背书、不修改时不得声称是修改版。它**不是 copyleft**，不要求
  开源链接到它的代码。
- openNURBS 自带 **zlib**（zlib license）与 **FreeType 2.6.3**（FTL/BSD 风格）：
  源码随 OpenNURBS 获取；zlib 会静态链接进 sidecar，分发产物时随附的
  openNURBS `LICENSE` 已包含 zlib 段落。
- **分发含 `3dm-sidecar` 的产物**（Docker 镜像/安装包）时，把 OpenNURBS
  `LICENSE` 全文与版权行放进产物，并保留本仓库的 `THIRD_PARTY_LICENSES.md`
  相关段落。仓库本身不提交二进制，所以“克隆 + 自建 + 自用”不触发再分发义务。
- 本目录源码属于 BiO 仓库，按仓库根 `LICENSE`（MIT）。

OpenNURBS 固定 tag：`v8.35.26251.13001`（与 Python 版 rhino3dm 8.35 同一代，
保证 `IsArc`/`IsPolyline` 判定尽量一致）。升级 tag 时同步改
`CMakeLists.txt`、`build.sh`、`THIRD_PARTY_LICENSES.md`，并重跑对拍测试。

## 已知限制

写回（`--write-brep-json`）的边界：

- **曲面只支持 `plane` / `nurbs(bspline)` / `revolution` / `extrusion`**；
  geom-core 的 `cylinder/cone/sphere/torus` 需要先转 NURBS（当前明确报错）；
- **曲线只支持 `nurbs` / `bspline`**；bio-geom 的 `line/arc/polyline` 会明确
  报错（M1-B1 不做类型转换）；
- **每条 trim 必须有 2D 曲线和 3D edge**：ON_Brep 要求 `m_c2i >= 0`、trim
  顶点 >= 0；singular / `ptonsrf` / `crvonsrf` 不在 M1-B1 范围（明确报错）；
- **bio-geom 不保存 per-trim 2D proxy 子域**（geom-core M1-A 的限制），写回按
  完整 2D 曲线域；sidecar JSON 里带了 `curve2d.domain` 时按子域写回；
- **挤出曲面的路径参数域**按 `[0, |vector|]` 重建；源曲面若用
  `m_t != [0,1]`（路径只占整条线的一段），v 参数无法从 JSON 恢复，自检会
  明确失败（不静默写错）；
- **有理坐标口径不同**：sidecar JSON 的 `poles` 是齐次坐标 + `weights`，
  bio-geom 的 `controlPoints` 是欧氏坐标 + `weights`；跨格式转写时数值表示会
  不同（几何一致）。M1-B2 建议统一成一种口径（或在 schema 里显式标注）；
- **只写 name + 默认图层**：输入 `layerIndex/layerId/color` 不重建（M1-B2
  文档层再做）；3dm 不存 shell，`shells` 只用于写后连通性诊断；
- **索引顺序**：sidecar 重读时按“从 faces 首次出现”重排
  surfaces/curves/edges/vertices；写回保留输入的相对顺序，所以只有输入本身
  是 sidecar 规范顺序时，重读的 index 才逐项相等（几何/引用关系不变）；
- **没有持久进程/缓存**（与读路径一致）。

读路径的边界（M1-A 及以前）：
- **Brep/Surface 不三角化，直接跳过**：OpenNURBS 没有
  `Mesh.CreateFromBrep`；要导入需先在 Rhino 里“转为网格（Mesh）”；
- **Extrusion 落成 `extrude-surface`**：外层轮廓 + 向量；封盖、内层洞只告警，
  轮廓开放时整条跳过（文档只接受闭合轮廓）；
- **3dm 块（InstanceDefinition / InstanceReference）不支持**，整块跳过并聚合告警；
- **Windows 构建待补**：当前 CMake 链接逻辑针对 GNU/Clang + Linux（静态库
  `--start-group`）；Windows 需要 MSVC 下重复链接 opennurbsStatic/zlib 目标并
  补 `.exe` 发现（客户端已按 `platform === 'win32'` 生成 `.exe` 候选，但未实测）；
- **macOS 未实测**：CMake 会走 `UNIX AND NOT APPLE` 之外的链接分支，理论上
  `opennurbsStatic` 自带 Apple framework 依赖，但未在本机验证；
- 整份模型驻留内存（与 Python 版同语义）；峰值约等于“模型解码后的两份精度
  顶点”，1.73 GiB 文件约 3.4 GB；
- 数字最短往返表示，与 Python **逐字节**不一定相同（值等价）；`NaN`/`Inf`
  写成 `null`；
- Mesh 顶点用 OpenNURBS 的双精度接口（`Mesh.Vertex(i)`），Python 版取
  float32 顶点；两者在 1e-6 量级内可能不同（对建筑模型无意义，测试按 1e-6
  容差比较）；
- 没有持久进程/缓存：每次导入 spawn 一个新进程（与 Python 版一致；进程启动
  开销 < 50 ms）。

## 排障

| 现象 | 处理 |
|---|---|
| `build.sh` 报 “无法从 GitHub 获取 openNURBS” | 检查网络/代理；或自备源码用 `-DBIO_3DM_OPENNURBS_SOURCE_DIR=…`；或暂不构建，客户端会回退 Python |
| `cmake` 报找不到 `opennurbs.h` | `BIO_3DM_OPENNURBS_SOURCE_DIR` 指向了子目录；要指到 opennurbs 仓库根 |
| `bio-3dm-native-unavailable` 且 message 提到 `BIO_3DM_NATIVE_BIN` | 显式配置不可用；删掉该变量让客户端自动发现/回退，或修好路径 |
| `bio-3dm-native-exit`，stderr 为空 | 文件不是 3dm/版本过新；先用 Rhino 另存为 7 或更早版本再试 |
| 导入成功但 Brep 没出现 | 预期行为：先转 Mesh（见“已知限制”） |
| HTTP 响应里 `stats.backend === 'python'` | 没找到二进制（或 `BIO_3DM_NATIVE_BIN` 未设置）；看 `warnings` 里的回退原因，按 `build.sh` 构建后重启服务 |
