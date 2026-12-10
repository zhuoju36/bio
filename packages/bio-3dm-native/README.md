# `@building-in-one/bio-3dm-native`

原生 3dm 导入：**按文件路径**交给原生 sidecar 解析，把 sidecar 的 NDJSON 映射
成与 `bio-3dm` 相同的 `ArchDocument`。sidecar 有两个后端，输出**同一份协议**：

1. **C++ / OpenNURBS（首选）**：`tools/3dm-sidecar` 构建出的 `3dm-sidecar`
   可执行文件，直接读对象表；
2. **Python / rhino3dm（回退）**：`tools/rhino3dm-sidecar/import_3dm.py`，开发机
   没有构建二进制时的便利路径。

`stats.backend` 会标明这次实际用了哪个后端（`'native-cpp'` / `'python'`），
回退时 `warnings` 里还会有一条显式“已回退 Python”的说明。

## 为什么不是直接用 `bio-3dm`

`bio-3dm` 走 `rhino3dm` wasm，解析前有 64 MiB 上限，且 1.73 GiB 文件在约 4 GB
地址空间处直接 `Aborted()`。原生 sidecar 能读同一份文件（C++ 实测 37.9 s /
113,988 对象 / RSS 3.37 GB；Python 回退 68.5 s / 3.5 GB）。本包把“读文件”放在
子进程里，Node 只持有对象层文档。

## 用法

```ts
import { import3dmFromPath } from '@building-in-one/bio-3dm-native'

const { document, warnings, stats } = await import3dmFromPath('/data/model.3dm', {
  // 缺省 'auto'：先找 3dm-sidecar，找不到再回退 Python
  backend: 'auto',
  timeoutMs: 300_000,
  onProgress: ({ objects, elapsedMs }) => console.log(objects, elapsedMs),
})
console.log(stats.backend, stats.importedObjects)
```

- 只用 C++（生产/验收，找不到直接报错，绝不回退）：
  `{ backend: 'native', binaryPath: '/opt/bio/bin/3dm-sidecar' }`；
- 只用 Python：`{ backend: 'python', pythonPath: '/tmp/bio-3dm-native-venv/bin/python' }`；
- 默认发现顺序：`BIO_3DM_NATIVE_BIN` → 仓库 `tools/3dm-sidecar/build/{cmake,bin,}` →
  `PATH` 上的 `3dm-sidecar`。**显式设置 `BIO_3DM_NATIVE_BIN` 但路径不可用时直接
  报错**，不会静默回退（否则“配了却跑了 Python”无法排查）。

`document` 是合法 `ArchDocument`（单位固定米，已校验）；`warnings` 是逐条可读
的告警（不支持的几何会**聚合**成一条，避免 10 万+ 条淹没响应）；`stats` 含
对象数、按类型跳过数、文件字节数、sidecar/Node 耗时、sidecar 峰值 RSS 与
`backend`。

## 前置条件

**C++ 后端（推荐）**：

```bash
tools/3dm-sidecar/build.sh          # 产物：tools/3dm-sidecar/build/cmake/3dm-sidecar
# 或构建到别处并显式指定：
# export BIO_3DM_NATIVE_BIN=/tmp/bio-3dm-build/3dm-sidecar
```

需要 CMake ≥ 3.16、git 与 C++17 编译器；OpenNURBS 由脚本按固定 tag 拉取，
不入库。构建失败时本包自动回退 Python。详见 `tools/3dm-sidecar/README.md`。

**Python 回退**（可选）：

```bash
python3 -m venv /tmp/bio-3dm-native-venv
/tmp/bio-3dm-native-venv/bin/pip install -r tools/rhino3dm-sidecar/requirements.txt
```

sidecar 脚本默认从仓库 `tools/rhino3dm-sidecar/import_3dm.py` 解析；部署到
其他位置时用 `sidecarPath` 或 `BIO_3DM_NATIVE_SIDECAR`。显式给 `sidecarPath`
**且不写 `backend`** 时按旧语义只走 Python（单测/自定义脚本用）；要让它仍然
优先二进制请显式写 `backend: 'auto'`。

## 契约

- `import3dmFromPath(path, options?) → Promise<{ document, warnings, stats }>`
- 错误是值的一部分：`Bio3dmNativeError.code` 取
  `bio-3dm-native-unavailable | invalid-path | spawn-failed | timeout | exit |
  sidecar-error | protocol | invalid-document`。
- 失败不返回半成品文档；成功才 `replaceDocument`。
- sidecar 的 stdout 按行流式解析（`readNdjsonRecords`），单行可以很大（Mesh），
  但不会把整份输出读进内存。
- 二进制发现是纯函数（`planNative3dmBinaryResolution`，`exists`/`isExecutable`
  注入），单测不需要造真实目录。

## 支持的几何

`point` / `line` / `polyline` / `arc` / `spline` / `circle` / `ellipse` /
`mesh` / `extrusion` / **块定义 + 块实例（R5）**，以及（检测到 OCCT sidecar 时）
**Brep → `polysurface`**；组与用户字符串/不透明用户数据随 R5 一起导入。

### R5：块/组/用户数据

- `InstanceDefinition` → `block-definition`（定义内几何保持在定义里，嵌套实例
  只写 `definitionId`）；`InstanceReference` → `block-instance`。实例不会被展开
  成普通对象，块内部对象也不会进顶层 `objects`；变换只支持“平移 + 绕 Z 旋转 +
  三轴缩放”，其它变换告警跳过。
- `ON_Group` → `document.groups`：成员按 3dm 对象 GUID 映射，映射不到的对象
  从组里移除并聚合告警。
- 对象/图层/文档 `userStrings` 原样导入；未知类 `ON_UserData` 以
  `{pluginId,classId,dataBase64,archiveVersion}` 保留；已知类只有类信息、不能
  安全转字节，明确告警跳过。
- 开关：`{ blocks: false }` / `{ groups: false }` / `{ userData: false }` 只对
  C++ 后端生效（Python 回退本来就不输出块）。
- `stats` 追加 `blocks / blockInstances / groups / userStrings / userDataOpaque`。

## Brep → `polysurface`（P362）

`3dm-sidecar --breps` 把 `ON_Brep` 的精确曲面/trim 描述成 JSON，本包再调
OCCT sidecar（`importBrepJson`）重建 TopoDS、缝合、三角化，落成文档
`polysurface`：

```ts
const { document, stats, warnings } = await import3dmFromPath('/data/model.3dm', {
  backend: 'native',
  binaryPath: '/opt/bio/bin/3dm-sidecar',
  occtBinPath: '/opt/bio/bin/bio-occt-sidecar', // 缺省用 BIO_3DM_OCCT_BIN / BIO_OCCT_NATIVE_BIN 发现
  maxBreps: 50,                                  // 缺省 BIO_3DM_MAX_BREPS=200
})
```

- 专用环境变量 `BIO_3DM_OCCT_BIN` 只给 Brep 转录用，不会让 demo 服务切到原生
  SolidKernel 后端（后者看 `BIO_OCCT_NATIVE_BIN`）；
- **没有 OCCT sidecar 时行为不变**：不传 `--breps`，Brep 仍按类型聚合跳过，
  但 warning 会明确写“OCCT sidecar 不可用 + 原因”，不是静默；
- **预算**：`BIO_3DM_MAX_BREPS`（默认 200，0=关闭）、
  `BIO_3DM_BREP_BUDGET_MS`（默认 120 s）、`BIO_3DM_BREP_MAX_RSS_MB`（默认 4 GiB）。
  命中任一预算就停止后续转换，已转换对象照常返回；
- **stats**：`brepsImported / brepsSkipped / brepsBudgetHit`；超过 8 MB 的
  B-Rep 快照跳过（文档 `polysurface.brep.dataBase64` 硬上限），不写坏文档；
- **诚实失败**：OCCT 逐面重建，单面/单对象失败只记 warning；失败原因按条数
  聚合，不伪造几何。具体面类型支持矩阵见
  [`docs/native-occt-sidecar.md`](../../docs/native-occt-sidecar.md) §3.2；
- 实测（206 MiB，`BIO_3DM_MAX_BREPS=50`）：50 个 Brep 中 **46 个成功**、
  17,137 三角形、单 Brep 平均 70 ms；关闭 `--breps` 时原有 **1,934** 对象
  数字不变。

### Extrusion → `extrude-surface`

`ON_Extrusion` / `rhino3dm.Extrusion` 逐行输出
`kind:'extrusion'`（`profile` 与曲线行同构 + `vector` + `cappedTop` /
`cappedBottom` / `profileCount`），Node 侧先建轮廓曲线对象，再建
`extrude-surface`。因此一个 Extrusion 会落成两个文档对象，`stats.importedObjects`
可能大于源对象表中的可导入对象数。

- 轮廓取外层 index 0；轮廓不闭合 → 整条跳过并聚合告警（文档要求闭合轮廓）；
- 封盖没有文档语义 → 曲面照建，聚合告警“封盖未导入（Brep 转换后支持）”；
- 内层轮廓（洞）→ 只导入外层并聚合告警；
- PolyCurve 轮廓先转 NURBS 再走同一条曲线分类；
- Python 回退脚本输出同一协议行，两后端计数一致。

与 wasm 路径的差异：

- 没有 Brep 三角化（wasm 路径也没有，但 wasm 路径有 64 MiB 上限）；
- NurbsCurve 的精确圆/弧用 OpenNURBS 的 `IsArc`（圆再判 `IsCircle`）还原；椭圆
  没有对应的 API 分支，退化成控制点样条（近似）并聚合告警；

## 测试

```bash
pnpm --filter @building-in-one/bio-3dm-native test
```

- 单测用 Node 假 sidecar / 假二进制覆盖协议、发现优先级、spawn 参数（路径含
  空格/Unicode）、超时、退出码，不需要 Python 或 C++ 构建；
- 集成测试在 `3dm-sidecar` 已构建时用真实二进制跑 206 MiB 文件，并与 Python
  后端对拍对象数/kinds/skippedByKind；Python venv 不存在时只跑 C++ 侧断言；
- 1.73 GiB 对拍用 `BIO_3DM_NATIVE_FULL_TEST=1` 显式开启。

## 许可证

C++ 后端静态链接 McNeel **openNURBS**（宽松许可，可静态链接；分发需附许可
文本）；Python 回退用 **rhino3dm**（MIT）。本包与仓库一致采用
`MIT OR Apache-2.0`。见 `THIRD_PARTY_LICENSES.md` §1 / §10。

## 中性 B-Rep 导入 / 导出（M1-B2）

原生 C++ 后端默认用 **`--breps-topology`** 读 Brep：sidecar 输出完整
`topology` 索引表，本包直接映射成文档 `brep` 对象（`GeoBrepDef`），**不调用
OCCT**。`stats.brepMode` / `stats.brepsTopology` / `stats.brepsJsonBytes` 给出
本次模式、导入数与中性 JSON 体积。

```ts
const { document, stats } = await import3dmFromPath('/data/model.3dm', {
  backend: 'native',
  maxBreps: 0, // 0 = 全量；缺省 200
})
// stats.brepMode === 'neutral'，document.objects 里是 kind:'brep'
```

- `breps: false`：完全关闭 Brep 导入；
- `brepFallback: 'occt'`：显式走旧 P362 路径（`--breps` → OCCT 重建
  `polysurface`），用于差分/回退；缺省 `'none'`；
- 只有 `faces`、没有 `topology` 的旧 Brep 行仍按中性 Brep 导入，但
  `topologyComplete=false`（edges/vertices/shells 为空）并给出告警；不偷偷
  spawn OCCT。需要旧的 `polysurface` 重建请显式 `brepFallback:'occt'`；
- `maxBreps: 0` 表示全量（中性格局）；OCCT 回退仍把 0 当“关闭”。

导出：`export3dmWithBreps(document, options)` 先用原生 sidecar
`--write-brep-json` 把 `brep` 对象写成 Brep-only 3dm，再由 `bio-3dm` 合并
点/曲线/网格/块。没有 sidecar 或没有传入 `brepBytes` 时**显式失败**，不会
“导出成功但静默少了 Brep”。

```ts
import { export3dmWithBreps } from '@building-in-one/bio-3dm-native'
const { bytes, warnings, stats } = await export3dmWithBreps(document, {
  timeoutMs: 300_000,
})
```

实测（206 MiB / 30,552 Brep，Release sidecar）：全量中性导入 15.0 s /
Node RSS 673 MB（Brep 关闭 5.0 s；旧 OCCT 200 预算 90.7 s）；全量导出 →
重导入 30,552 个 Brep，拓扑计数（surfaces/curves/trims/loops/faces/edges/
vertices/shells）逐项一致，3dm 152.5 MB，导出 33.4 s、重导入 16.2 s。
