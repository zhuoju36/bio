# P322：native / IO 资源放大与 DoS 修复

> 审查报告 P0/P1（资源放大 / DoS）的修复记录。范围：`native/occt-sidecar`、
> `bio-occt-native` 客户端、`bio-gltf`、`bio-mesh`（PLY）、`bio-3dm`、
> `bio-geo` 网格校验、`bio-struct-from-draft` 的 `export-dxf`。不扩大范围：
> 未改 wasm 内核、未改 UI、未改求解链路。

## 1. 修复清单

### 1.1 `native/occt-sidecar`

| 问题 | 修复 |
|---|---|
| `std::getline` 在判 64 Mi 上限**之前**把整行读进内存 | 新增 `BoundedLineReader`：逐字节读取、只在 `kMaxLineChars` 内累积；超限后丢弃到行尾并报 `sidecar-limit-exceeded`，同一进程继续服务 |
| `importBody` 没有字节上限（其余 BRep 编辑有） | 五处 BRep 入参统一走 `decodeBrepBase64`：**先按 base64 编码长度估上界**（`(len+3)/4*3`）拒绝，再解码后复核真实长度；口径 `kMaxBrepEditBytes` = 16 MiB |
| `createBsplineSurface` / `rebuildFace` 句柄只增不减 | 新增 `disposeSurface` / `disposeShape` 方法（幂等，不存在返回 false）；握手能力表 + limits 暴露 |
| `exportStlBinary` 用 5M 三角上限 → base64 可达 333 MB，必超单行 | 新增 `kMaxStlExportTriangles = 900,000`：二进制 STL 每三角 50 B，base64 4/3 后约 60 M 字符，给 64 Mi 单行留 JSON 信封余量；错误原文说明原因与下一步。`exportBody` 另接受**更低**的 `maxTriangles`（1..900000），高于上限被协议拒绝 |
| 客户端 `close`/`restart` 与握手并发 | `NativeOcctSidecar` 增加显式状态机 `idle → starting → running → closing → closed`；`close` 在同步入口置位并取消在途握手（杀掉刚 spawn 的进程，无孤儿）；`restart` 与 `close` 走串行锁；`#waitExit` 只复用**同一 child** 的 exit promise，修复"等错进程"的挂起 |

### 1.2 `bio-gltf`

| 问题 | 修复 |
|---|---|
| 菱形 DAG：同一节点被多个父节点引用，深度 64 可达 2^64 次展开 | 全局预算 `MAX_NODE_EXPANSIONS = 100,000`，命中后告警并停止剩余子树 |
| 同一 accessor 被大量节点复用 → 顶点总量无界 | `MAX_TOTAL_VERTICES = 1,000,000` |
| 对象总量无界（MODE_POINTS 一条索引 ≈ 一个对象，约 1 B : 1 对象） | `MAX_TOTAL_OBJECTS = 50,000` + `MAX_POINT_OBJECTS = 20,000`；点索引循环命中预算立即 break |
| 负 / 小数 `buffers[].byteLength` 被 `subarray(0, n)` 当成"从尾部倒数" | 解析前要求有限、非负整数，否则 `bio-gltf-invalid` |

### 1.3 `bio-mesh`（PLY）

| 问题 | 修复 |
|---|---|
| 0 属性自定义 element 每行不消费数据 → `element custom 1000000000` 空转十亿次 | 数据区对 `properties.length === 0` 的 element 直接跳过 |
| element count 无上限 | 头解析即拒绝：vertex/face > 5,000,000、其它 element > 20,000,000 |

### 1.4 `bio-3dm` / `bio-geo` / `export-dxf`

| 问题 | 修复 |
|---|---|
| `import3dm` 对任意大文件直接交给 rhino3dm | `BIO_3DM_MAX_IMPORT_BYTES = 64 MiB`，解析前拒绝（`bio-3dm-invalid`，错误原文含"超过导入上限"） |
| `bio-geo` 网格校验不检查 Float32 值，NaN/Infinity 可通过 | `validateMeshObject` 线性扫描 positions/normals 的 Float32，命中报 `geo-mesh-invalid`（带下标，命中即停） |
| `export-dxf` 未知 `units` 静默按 `m` | 缺省 `m`；`m`/`mm` 原样；其它值显式 `throw`（错误原文说明"不静默按 m 处理：单位错误会造成 1000 倍坐标偏差"） |

## 2. 上限一览（P322 后）

| 位置 | 上限 |
|---|---|
| sidecar 单行 | 64 Mi 字符（有界读取，超限丢弃整行） |
| BRep 入参（importBody / fillet / untrim / blend） | 16 MiB（解码前判 base64 上界） |
| STL 导出三角形 | 900,000（可传更低的 `maxTriangles`） |
| 每 session shape / surface / body | 256 / 256 / 256（可单独 dispose） |
| glTF 节点展开 / 累计顶点 / 对象 / 点对象 | 100,000 / 1,000,000 / 50,000 / 20,000 |
| PLY vertex / face / 其它 element 行数 | 5,000,000 / 5,000,000 / 20,000,000 |
| 3dm 导入字节 | 64 MiB |

## 3. 验收

### 3.1 单元 / 集成

- `pnpm run build`、`pnpm run typecheck`：0 错误。
- 目标包测试：`bio-gltf` 14/14、`bio-mesh` 17/17、`bio-geo/mesh` 10/10、
  `bio-3dm` 16/16、`bio-struct-from-draft/export-dxf` 20/20、
  `bio-occt-native/client` 33/33；真机 `native.integration` 29/29。
- 新增用例覆盖：负 byteLength、菱形 DAG、点/顶点/对象预算、PLY 0 属性与
  十亿级 count、3dm 64 MiB、Float32 NaN/Infinity、未知 units、长行、
  importBody 解码前拒绝、STL 三角上限、dispose 幂等、close/restart 竞态
  （fake sidecar 的 `slow-start` 模式）。

### 3.2 真机验收

`docs/ui-mockups/real/p322-acceptance.mjs`（真实 sidecar + 真实解析器）：

```bash
BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar-p322/bin/bio-occt-sidecar \
  node docs/ui-mockups/real/p322-acceptance.mjs
```

结果：**30/30 PASS，0 FAIL，0 SKIP**，日志见
`docs/ui-mockups/real/p322-verify-log.txt`。其中真机项包括：

- 64 MiB + 1 无换行超长行 → 1.3 s 内报上限，同进程 status 仍正常；
- `importBody` 22,369,638 字符 base64 → 解码前以"解码上界 16777230 B >
  16777216 B"拒绝；
- STL `maxTriangles=6` → "STL 三角形数超过导出上限 6"；`900001` → 协议上限
  拒绝；
- `disposeSurface`/`disposeShape` 真实释放、幂等、旧句柄 `sidecar-shape-not-found`；
- 客户端真实进程 `start→running、restart→running、close→closed`，重启换 pid、
  关闭后无残留。

### 3.3 回归

| 回归 | 结果 | 备注 |
|---|---|---|
| p257 高级曲面编辑 | **77/77 PASS** | 原脚本；`p257-verify-log.txt` |
| p290 实体截面显示 | **67/67 PASS** | 原脚本；`p290-verify-log.txt` |
| p294 坐标轴 gizmo + DXF 曲线 | **62/62 PASS** | 需 `DXF_MODULE=…/draft-rs/pkg/draft_io.js`；`p294-verify-log.txt` |
| p296 钢结构插件 | **114/114 PASS** | 见下注 |

本轮只改 native/IO 解析与校验，未改 UI/求解/交互。

> **p296 备注（如实）**：本分支基线的 `p296-acceptance.mjs` 仍用
> `.bio-steel-dialog` / `.bio-steel-foot` 选择器；P318 起钢结构对话框走
> `bio-ui` 的 `openDialogShell`，DOM 根变成 `.bio-steel-dialog-shell`、页脚
> 动作统一成 `.bio-dialog-shell-actions`，所以**基线脚本本身**在"首选项对话框"
> 处超时（与 P322 改动无关：本轮没有修改 `bio-plugin-steel-design` 或
> `bio-ui`）。用主分支已更新的同名回归脚本在本 worktree 重跑，结果为
> **114/114 PASS**，因此没有在本分支提交该脚本/log 的跨任务修改。

## 4. 已知未修 / 限制（如实报告）

1. **`deflection` 没有下限**：`exportBody`/`tessellate*` 的 `deflection`
   来自请求。极端小值会让 BRepMesh 在**三角数上限检查之前**生成海量三角
   （实测 Ø2 m 球 `deflection=1.2e-5` 可把 sidecar RSS 推过 5 GB 仍未完成）。
   本轮只把 STL 输出端按单行预算封顶，**没有**限制网格生成阶段的 deflection；
   客户端 `exportBody` 也不主动传 deflection（默认 0.01）。建议后续按形状
   包围盒尺度或 `IMeshTools_Parameters::MinSize` 限幅——但 bbox 含绝对坐标
   （大坐标场地偏移），不能简单用"对角线比例"，需单独设计。
2. **`tessellate*` 的 5M 三角响应仍可能超过 64 Mi 单行**：它按顶点数组返回
   JSON，不是 STL 的 50 B/三角。超限时客户端报 `sidecar-protocol-invalid`
   并重启进程（不会读到半截对象），但不是"提前明确拒绝"。
3. **glTF/PLY 上限是安全水位，非产品级导入预算**：正常建筑 glTF 远小于
   1M 顶点/50k 对象；点云超过 20k 点会被截断并告警。需要更大预算时应走
   分块/专用点云通道，而不是放宽到无界。
4. **`import3dm` 上限 64 MiB 与演示服务上传口径一致**，但大型 Rhino 模型
   会被明确拒绝；没有分块导入能力。
5. **gzip/压缩容器未处理**：本轮只限制解压后的字节数（调用方传入的
   `Uint8Array`），压缩炸弹需在 HTTP/文件读取层先解压再判上限。
