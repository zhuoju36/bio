# 原生 3dm sidecar（Python `rhino3dm`）

用**原生 Python `rhino3dm`**（MIT）读 3dm，把对象逐行写成 NDJSON，交给
`@building-in-one/bio-3dm-native` 映射成 `ArchDocument`。

## 为什么需要它

`packages/bio-3dm` 走的是 `rhino3dm` 的 **wasm** 路径，已实测：

| 文件 | wasm 路径 | 原生 Python |
|---|---|---|
| 206 MiB | `import3dm` 7.0 s、RSS 1.38 GB；30,552 Brep + 332 Extrusion 被跳过 | 10 s（sidecar）、RSS 0.49 GB |
| 1.73 GiB | 7.7 s 后 `Aborted()`（~4 GB 地址空间上限） | 82 s、113,988 对象、RSS 3.5 GB |

wasm 的 4 GB 地址空间与 `BIO_3DM_MAX_IMPORT_BYTES`（64 MiB）都是**路径本身**
的限制，不是文件坏了。原生 sidecar 按文件路径读，Node 只接收对象层 NDJSON，
不把原始字节读进 Node 内存。

## 安装（开发环境）

```bash
python3 -m venv /tmp/bio-3dm-native-venv
/tmp/bio-3dm-native-venv/bin/pip install -r tools/rhino3dm-sidecar/requirements.txt
```

`/tmp` 只是本仓库约定的开发位置（不提交、不入库，机器重启后重建即可）。
生产部署应把 venv 放进镜像/持久目录，并用环境变量指向它：

```bash
export BIO_3DM_NATIVE_PYTHON=/opt/bio-3dm-native/bin/python
```

## 直接运行

```bash
/tmp/bio-3dm-native-venv/bin/python tools/rhino3dm-sidecar/import_3dm.py \
  "/path/to/model.3dm" > model.ndjson
```

退出码：`0` 成功；`2` 读取/参数失败（stdout 已有一行 `error`）；`3` 缺少
`rhino3dm`。

## 线协议（NDJSON，`protocol: 1`）

1. **首行 header**

   ```json
   {"type":"header","protocol":1,"units":"mm","metersPerUnit":0.001,"objectCount":32158,
    "layers":[{"id":"<guid>","name":"结构","fullPath":"结构","parentId":null,
               "color":"#FF0000","visible":true,"locked":false}]}
   ```

   `layers` 的数组下标就是对象 `layerIndex` 的取值。坐标一律是**文件单位**，
   换算到米由 Node 侧做（ArchDocument 只支持 `m`）。

2. **对象行**（每个可导入对象一行）

   ```json
   {"type":"object","kind":"polyline","id":"<guid>","index":3,"layerId":"<guid>",
    "layerIndex":0,"name":"...","color":"#00FF00","visible":false,"locked":true,
    "points":[[0,0,0],[1000,0,0]],"closed":false}
   ```

   支持的 `kind`：`point` / `line` / `polyline` / `arc` / `spline` / `circle` /
   `mesh` / `extrusion`。`mesh` 用扁平数组（`positions` x,y,z 连续、`indices`
   每 3 个一三角、`normals` 可选）。`extrusion` 行带
   `profile`（与曲线行同构的嵌套对象）、`vector`、`cappedTop` / `cappedBottom`
   与 `profileCount`；外层轮廓取 index 0，PolyCurve 轮廓先转 NURBS 再分类。

3. **末行 done**

   ```json
   {"type":"done","warnings":[],
    "stats":{"objectCount":113988,"importedObjects":5837,"failedObjects":0,
             "skippedByKind":{"Brep":107440,"PolyCurve":45},
             "layerCount":311,"unitSystem":"m","elapsedMs":82215,
             "maxRssBytes":3504635904}}
   ```

   **不支持的几何不逐行输出**：10 万+ 个 Brep 逐行会把“跳过”变成几十 MB
   噪声；这里只给按 Rhino 类型汇总的计数，Node 侧生成一条聚合 warning。

4. **错误行**：`{"type":"error","code":"read-failed","message":"..."}`，随后
   非零退出。

## 支持的几何与跳过规则

| 文件里的类型 | 处理 |
|---|---|
| `Point` / `LineCurve` / `PolylineCurve` / `ArcCurve` / `NurbsCurve` / `Mesh` | 映射为 point/line/polyline/arc/spline/circle/mesh |
| `NurbsCurve` degree 1 | `TryGetPolyline` → 精确折线 |
| `NurbsCurve` 整圆/弧 | `TryGetCircle` / `TryGetArc` → 精确圆/三点弧 |
| 其余 `NurbsCurve` | 控制点当样条拟合点（**近似**，Node 侧聚合 warning） |
| `Brep` | **跳过**：原生 rhino3dm 没有 `Mesh.CreateFromBrep`，无法三角化 |
| `Extrusion` | 输出 `kind:'extrusion'`（外层轮廓 + 向量 + 封盖标志），Node 侧落成“轮廓曲线 + `extrude-surface`”；封盖/洞只告警 |
| `PolyCurve` / `Surface` / `TextDot` / `DimLinear` / `InstanceReference` | 跳过并计数 |
| 块定义内部对象（`IsInstanceDefinitionObject`） | 跳过并计数（3dm 块暂不支持） |

## 已知限制

- **没有 Brep 三角化**：这是原生 `rhino3dm` 的能力缺口，不是本脚本的 TODO。
  需要 Brep 的用户必须先在 Rhino 里转成 Mesh 再保存。Extrusion 不受此限制：
  它的轮廓 + 向量足以表达 `extrude-surface`，封盖/内层洞明确告警。
- **需要带网格/曲线**：文件里没有 Mesh、只有 Brep 时，原生路径能读但导入结果
  为空（会有聚合 warning 说明跳过了多少个 Brep）。
- **Python 部署**：服务端必须能找到安装了 `rhino3dm` 的解释器；找不到时
  `@building-in-one/bio-3dm-native` 返回 `bio-3dm-native-unavailable`，HTTP
  路由回 503 并给出安装步骤。
- **椭圆**：字符串 `TryGetEllipse` 的 Python 绑定字段不稳定，椭圆会退化成
  控制点样条（近似），不伪造 ellipse 对象。

## 许可证

`rhino3dm` 在 PyPI 与 npm 上均为 **MIT**（McNeel）。见
[`THIRD_PARTY_LICENSES.md`](../../THIRD_PARTY_LICENSES.md) §1 与
[`docs/adr/0004-license-constraints.md`](../../docs/adr/0004-license-constraints.md)。
本脚本本身随仓库以 `MIT OR Apache-2.0` 发布。
