# `@building-in-one/bio-3dm-native`

原生 3dm 导入：**按文件路径**交给 Python `rhino3dm`（MIT）解析，把 sidecar 的
NDJSON 映射成与 `bio-3dm` 相同的 `ArchDocument`。

## 为什么不是直接用 `bio-3dm`

`bio-3dm` 走 `rhino3dm` wasm，解析前有 64 MiB 上限，且 1.73 GiB 文件在约 4 GB
地址空间处直接 `Aborted()`。原生 Python 能读同一份文件（实测 82 s / 113,988
对象 / RSS 3.5 GB）。本包把“读文件”放在子进程里，Node 只持有对象层文档。

## 用法

```ts
import { import3dmFromPath } from '@building-in-one/bio-3dm-native'

const { document, warnings, stats } = await import3dmFromPath('/data/model.3dm', {
  // 显式解释器；省略时按 BIO_3DM_NATIVE_PYTHON → 开发 venv → python3 → python 探测
  pythonPath: '/tmp/bio-3dm-native-venv/bin/python',
  timeoutMs: 300_000,
  onProgress: ({ objects, elapsedMs }) => console.log(objects, elapsedMs),
})
```

`document` 是合法 `ArchDocument`（单位固定米，已校验）；`warnings` 是逐条可读
的告警（不支持的几何会**聚合**成一条，避免 10 万+ 条淹没响应）；`stats` 含
对象数、按类型跳过数、文件字节数、sidecar/Node 耗时与 sidecar 峰值 RSS。

## 前置条件

需要一个安装了 `rhino3dm` 的 Python 解释器。仓库内约定：

```bash
python3 -m venv /tmp/bio-3dm-native-venv
/tmp/bio-3dm-native-venv/bin/pip install -r tools/rhino3dm-sidecar/requirements.txt
```

sidecar 脚本默认从仓库 `tools/rhino3dm-sidecar/import_3dm.py` 解析；部署到
其他位置时用 `sidecarPath` 或 `BIO_3DM_NATIVE_SIDECAR`。

## 契约

- `import3dmFromPath(path, options?) → Promise<{ document, warnings, stats }>`
- 错误是值的一部分：`Bio3dmNativeError.code` 取
  `bio-3dm-native-unavailable | invalid-path | spawn-failed | timeout | exit |
  sidecar-error | protocol | invalid-document`。
- 失败不返回半成品文档；成功才 `replaceDocument`。
- sidecar 的 stdout 按行流式解析（`readNdjsonRecords`），单行可以很大（Mesh），
  但不会把整份输出读进内存。

## 支持的几何

`point` / `line` / `polyline` / `arc` / `spline` / `circle` / `mesh`。Brep /
Extrusion **跳过并告警**：原生 `rhino3dm` 没有 `Mesh.CreateFromBrep`，无法
三角化；需要 Brep 时先在 Rhino 里转成 Mesh。3dm 块（InstanceDefinition /
InstanceReference）同样不支持。

与 wasm 路径的差异：

- 没有 Brep/Extrusion 三角化（wasm 路径也没有，但 wasm 路径有 64 MiB 上限）；
- NurbsCurve 的精确圆/弧用 `TryGetCircle` / `TryGetArc` 还原；椭圆没有可靠的
  Python 绑定，退化成控制点样条（近似）并聚合告警；
- 不导入块定义/实例。

## 测试

```bash
pnpm --filter @building-in-one/bio-3dm-native test
```

单测用 Node 假 sidecar 覆盖协议/映射/超时/退出码，不需要 Python；集成测试在
`/tmp/bio-3dm-native-venv` + `rhino3dm` 存在时用真实 Python 现场生成小 3dm
并走完整链路，否则自动 skip。

## 许可证

`rhino3dm`（npm 与 PyPI）为 **MIT**；本包与仓库一致采用
`MIT OR Apache-2.0`。见 `THIRD_PARTY_LICENSES.md` §1。
