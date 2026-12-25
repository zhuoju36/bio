# ADR-0037 结构模型导出 DXF（P6.4）：与 P6.1 导入对称的二维映射

- 状态：**accepted（P6.4 范围，2026-11-27）**
- 关联：ADR-0011（CAD 编辑是基础专业）、ADR-0017（文档层 SI / 定义引用）、
  ADR-0028（构件按维度命名）、ADR-0030（实体单元）、ADR-0031（DXF 导入）、
  ADR-0035（通用显式编组）
- 交付包：`bio-struct-from-draft`（转换层）、`bio-plugin-struct-workbench`（客户端）、
  `examples/bio-demo-web`（`POST /api/struct/export-dxf`）
- 上游内核：`draft-rs` 的 `draft-io`（wasm，`read_drawing` / `write_dxf`），
  **未改 draft-rs**

## 背景

P6.1（ADR-0031）只解决了"图纸 → 结构模型"：LINE / LWPOLYLINE / ARC / CIRCLE
→ 框架 / 连接。工程上还有反向需求：把在 BiO 里建好的结构模型交给 CAD 做
施工图底图、审图或与其它专业叠图。

导出必须回答与导入对称的四个问题：

1. **模型实体用哪个 DXF 图元表达**：框架、面、体块、连接、支座、结点各自
   能写成什么？写不了的怎么报告？
2. **图层怎么组织**：P6.1 导入靠"图层 → 目标类型 + 标高"的映射，导出的
   图层名必须让这条映射仍然可用。
3. **单位与精度**：文档层是米；CAD 常按毫米画图。坐标取几位小数？
4. **Z 怎么办**：`bio-draft` 的二维契约只有 `points`。结构模型是三维的，
   导成二维 DXF 必然丢信息——丢哪些、怎么如实说？

同时必须明确一条能力边界：**不写 3DFACE**。P6.1 的导入只把
LINE / LWPOLYLINE 当线段，3DFACE 只会进 `skipped`；导出一旦写 3DFACE，
"导出再导入"就不再是同一套图元，用户也无法预期哪些东西会回来。面按
**闭合多段线**导出，体块按**线框**导出，是本 ADR 的核心取舍。

## 决策

### D1 映射表（模型 → DXF）

| 模型实体 | DXF 表达 | 说明 |
|---|---|---|
| 框架 `frame` | `line`（1 条） | `points = [x0,y0,x1,y1]`；另写 `points3d` 保留真实 Z |
| 面 `surface` | 闭合 `polyline` | 3 / 4 角点按顺序 + **重复首点**闭合；四角同 Z 写 OCS `elevation` |
| 体块 `solid` | 线框 `line` | hex8 12 条棱、tet4 6 条棱；每条带 `points3d` |
| 连接 `link` | `line` | 单独 `LINK` 图层；`points3d` 保留两端 Z |
| 支座 `support` | `point` | 锚在构件端点（与派生结点同坐标）；`points3d` 保留 Z |
| 结点 `node`（可选） | `point` | 派生结点按三维坐标去重；`points3d` 保留 Z |

写出的 `kind` 只有 `line` / `polyline` / `point` 三种——正是 P6.1 导入能
消费的那三种（`point` 在导入侧进 `skipped`，但它表达"支座 / 结点"的语义）。

### D2 图层策略

三种模式，图层名是**稳定契约**（客户端 / 验收 / 未来 roundtrip 规则都按它读）：

| 模式 | 构件（frame / surface / solid） | 连接 / 支座 / 结点 |
|---|---|---|
| `kind`（默认） | `FRAME` / `SURFACE` / `SOLID` | `LINK` / `SUPPORT` / `NODE` |
| `section` | `FRAME-<sectionId>` / `SURFACE-<sectionId>`；缺截面 `FRAME-UNSET` / `SURFACE-UNSET`；体块 `SOLID` | 同上 |
| `group` | `GROUP-<firstGroupId>`（升序第一个）/ 未分组 `UNGROUPED` | 同上 |

- `LINK` / `SUPPORT` / `NODE` **不随模式变化**：它们没有截面 / 编组语义，
  硬塞进 `GROUP-*` 只会让"编组图层"名不副实。
- **多组取第一个并在 `notes` 报告**（列出构件 id）。静默取任意一个会让用户
  无法预期；把构件复制到多个组图层又会造成重复图元。
- 缺截面构件在 `section` 模式落 `FRAME-UNSET` / `SURFACE-UNSET`，并在
  `notes` 点名——不编一个 `-0` 冒充截面 id。
- 图层名排序后输出；统计的键也排序，保证同输入两次导出逐位相同。

### D3 单位与精度

- `units: 'm'`（默认）：坐标就是文档单位（米）；
- `units: 'mm'`：x / y / z 与面 `elevation` 一律 **×1000**；
- `precision`：默认 **6** 位小数（米制 1 µm；mm 制 1 nm），0–9 可配。
  取整用十进制 `toFixed` 后转回数字，`-0` 归一成 `0`；
- `DxfExportLayerInfo.elevationM` **始终以米**报告（与图层规则 `z` 同单位），
  不随 `units` 缩放。同图层出现多个 Z → `null` + note。

### D4 Z：能保留的保留，不能保留的如实说

`bio-draft` 的二维契约 `points` 不变；draft-rs 的产物支持可选字段
`points3d` / `elevation`：

- `line` / `point`：同时写 `points` 与 `points3d`。框架、连接、体块棱、
  支座 / 结点因此**保留真实 Z**；2D `points` 只是投影（竖直杆会退化成点）。
- `polyline`（面）：二维顶点 + 重复首点闭合；四角同 Z（用 1e-9 m 判等）时
  写 OCS `elevation`。翘曲 / 斜面**不写** `elevation`，并在 `notes` 点名——
  二维多段线只有一个标高，写首点或平均值都是猜。
- 每个图层的 Z 另收集到 `layerInfo[].elevationM`（米），供重新导入时填
  图层规则 `z`。

**往返约束（必须写清）**：P6.1 的导入层**暂不消费 `points3d`**，Z 仍由
"图层规则的 `z`"给出。因此"导出 → BiO 再导入"只在同标高模型上能逐点回到
原 Z；跨标高的模型会退回规则给的单一 z。对任何支持三维的 CAD，
`points3d` 里的标高是真的；对 BiO 自己的二维导入，标高按规则重建。

### D5 不可表达项：`skipped` 与 `notes` 分工

`skipped[]` 记录"某个源实体 / 某类面没写出"：

| code | 计数口径 | 场景 |
|---|---|---|
| `solid-face-not-exported` | 面数（hex8 6 / tet4 4） | 体块只写线框，面 / 网格无 DXF 表达 |
| `frame-points-invalid` | 实体数 | 控制点不是恰好 2 个有限三维点 |
| `surface-corners-unsupported` | 实体数 | 角点不是 3 / 4 个有限三维点 |
| `solid-vertices-unsupported` | 实体数 | 顶点不是 4（tet4）/ 8（hex8） |
| `link-positions-invalid` | 实体数 | 连接端点不是恰好 2 个有限三维点 |
| `support-anchor-missing` | 实体数 | 支座 target 解析不到构件 / 端点 |
| `node-invalid` | 实体数 | 孤立结点不是有限三维点 |
| `member-kind-unsupported` | 实体数 | 构件 kind 不是 frame / surface / solid |

`notes[]` 记录"整份导出的局限"：

- 图元写 `points` + `points3d`、面写 `elevation`、重新导入按图层规则给 z；
- mm 换算；
- 同图层混合标高（`elevationM = null`）；
- 3 角点面按 3 点闭合多段线导出（P6.2 的 3 角点面尚未进入文档契约）；
- 非共面 / 斜面只写二维投影；
- 多组构件取第一个组；
- section 模式下的缺截面构件；
- 选择范围只导所选构件、连接只在两端都属于所选构件时导出。

**3 角点面**：当前文档契约 `corners` 是四元组，P6.2 才支持三角点。转换层
仍对运行时出现的 3 角点按"3 点闭合多段线"导出并记 note——不因为类型系统
还没支持就把一个合法几何静默丢掉。

### D6 选择范围

请求 `scope: 'selection'` + `memberIds`（正整数、去重、升序）：

- 构件：只导 id 命中的；
- 连接：**两端都落在所选构件的结点上**才导（否则省略，不计 skipped——
  它不在选择里，不是"写不出来"）；
- 支座：锚在所选构件上才导；
- 结点：只导所选构件的结点；孤立结点不属于任何构件，选择范围下不导；
- 不存在的 id → **400 `dxf-member-ids-unknown`**，逐个点名。静默少导几根
  会让用户以为"选择导出成功"，实际漏了东西。

### D7 服务端：只读命令，内核可缺失

`POST /api/struct/export-dxf`

```jsonc
{
  "scope": "all",                 // all | selection
  "memberIds": [1, 2],            // 仅 selection
  "units": "m",                   // m | mm
  "layerMode": "kind",            // kind | section | group
  "includeLinks": true,
  "includeSupports": false,
  "includeNodes": false
}
```

成功 200：

```jsonc
{
  "ok": true, "format": "dxf",
  "filename": "门式刚架.dxf",
  "bytesBase64": "…", "bytes": 12345,
  "stats": { "entities": 46, "byKind": {"line": 21, "polyline": 1, "point": 24},
             "bySource": {"frame": 2, "surface": 1, "solid": 2, "link": 1, "support": 2, "node": 22},
             "byLayer": {"FRAME": 2, "…": 0}, "members": 5, "skipped": 10 },
  "layers": [ { "name": "FRAME", "entities": 2, "elevationM": 0 } ],
  "bbox": { "minX": 0, "minY": 0, "maxX": 40, "maxY": 3 },
  "skipped": [ { "code": "solid-face-not-exported", "kind": "solid",
                 "count": 6, "ids": [4], "reason": "…" } ],
  "notes": ["…"]
}
```

- **只读**：不改文档、不占撤销栈、不发文档变更事件。因此**模型锁不拦导出**，
  求解进行中也不拦；`locked` 参数只把这条决策显式化，测试会传 `true` 并断言
  仍然 200。
- 内核路径 `DXF_MODULE` → `DRAFT_MODULE` **请求时**解析；缺失 / 非绝对路径 /
  非普通文件 → 503 并给"怎么构建（wasm-pack build --target nodejs）、怎么配"。
  旧产物缺 `write_dxf` → 503 `dxf-write-unsupported`（部署问题，不是模型问题）。
- 没有文档 → 409；空模型 / 无可表达几何 → 422 `dxf-nothing-to-export`
  并把 `skipped` 一并带回（不能只说"失败"）；写字节失败 → 422
  `dxf-write-failed`；转换层内部异常 → 500 `dxf-export-failed`。
- 请求体只有选项，1 MB 上限只挡畸形 / 恶意请求；输出规模由模型决定，
  不设用户无法理解的图元数阈值（与 CSV 导出同一口径）。

### D8 客户端：一步导出，不设"预览"

导入需要"预览 → 确认"是因为它会**写文档**；导出只读，服务端直接返回字节、
浏览器下载。因此对话框只有一步：

- 范围（全部 / 当前选中；未选中时"当前选中"禁用并说明）；
- 单位（m / mm）、图层模式（kind / section / group）；
- 包含连接 / 支座 / 结点（默认链接开、支座与结点关——几何优先）；
- 成功后下载并提示"文件 · 图元数 · 图层数 · 跳过数"；
- 失败（空模型 / 缺内核 / 无可表达几何）**对话框不关**，显示服务端原文
  与 issues，改选项可重试；
- 下载失败时明确说"已生成但下载失败"，绝不假装成功；
- 样式只用 `--bio-*` token；i18n 中英成对。

### D9 往返约束与"哪些东西回不来"

导出 → `read_drawing` → 再导入（P6.1 规则）的边界：

| 源实体 | 导出 | 再导入 |
|---|---|---|
| 框架 | `line` | ✅ 按 `FRAME*` 图层规则回读 |
| 连接 | `line` | ✅ 按 `LINK` 图层规则回读 |
| 面 | 闭合多段线 | ❌ P6.1 没有面目标；按图层忽略，**如实记 `layer-ignored`** |
| 体块 | 18 条线框 | ❌ P6.1 没有体块目标；按图层忽略，**如实记 `layer-ignored`** |
| 支座 / 结点 | point | ❌ P6.1 不消费 point，记 `kind-unsupported` / `layer-ignored` |

图层数：DXF 必有默认图层 `0`，所以读回图层数 = 导出图层数 + 1。
这是验收与往返测试的固定断言，不是巧合。

## 被否方案

1. **写 3DFACE 表达面**：draft-rs 的新 writer 其实已支持 `face3d`，但 P6.1
   导入只认线段，写了也回不来；任务书明确不做。保持"面 = 闭合多段线"，
   让"导出再导入"至少把面的轮廓读成框线。
2. **体块写面网格 / HATCH**：同样不在 P6.1 导入能力内，而且会把"线框预览"
   变成用户看不懂的填充。线框 + `solid-face-not-exported` 报告更诚实。
3. **把 Z 编码进图层名**（如 `FRAME@4`）：会破坏 `section` / `group` 的
   稳定图层名，也让"图层规则 → 目标"的映射变成字符串解析。Z 走 `points3d`
   与 `elevation`，图层只承载类型 / 截面 / 编组。
4. **用 `closed: true` 不重复首点**：draft-rs 产物支持 `closed`，但
   `bio-draft` 契约不透出它，P6.1 的 `entityLineSegments` 只依赖顶点序列；
   用 `closed` 会让重新导入少最后一段（P6.1 已知偏差）。因此仍重复首点。
5. **图层颜色 / 线型 / DWG 导出**：明确不做（任务书 §明确不做）。图层只承载
   组织语义，不承载样式。

## 错误码（HTTP）

| 码 | 状态 | 含义 |
|---|---|---|
| `dxf-module-missing` / `dxf-module-unreadable` | 503 | 没有可用的 `draft_io.js`（含构建 / 配置步骤） |
| `dxf-write-unsupported` | 503 | 旧产物缺 `write_dxf` |
| `capability-missing` | 503 | 当前 profile 没装结构工作台 |
| `request-invalid` | 400 | 请求体不是 JSON 对象 |
| `dxf-scope-invalid` / `dxf-units-invalid` / `dxf-layer-mode-invalid` / `dxf-export-option-invalid` | 400 | 选项不受支持 |
| `dxf-member-ids-invalid` / `dxf-member-ids-unexpected` / `dxf-member-ids-unknown` | 400 | 选择范围参数不对 |
| `document-missing` | 409 | 还没有打开文档 |
| `dxf-nothing-to-export` | 422 | 没有可写出的几何（带 skipped） |
| `dxf-write-failed` | 422 | writer 拒绝（图元能力漂移等） |
| `dxf-export-failed` | 500 | 转换层内部异常（程序缺陷） |

## 验证

- 转换层单测：`packages/bio-struct-from-draft/src/export-dxf.test.ts`（19 项：
  映射、三种图层、mm / precision、选择范围、空模型、3 角点、不可表达项、
  体块面 skipped、畸形输入、确定性、写盘 JSON 形状）；
- 往返集成：`export-dxf.roundtrip.test.ts`（4 项：导出 → `write_dxf` →
  `read_drawing`，图元 / 图层 / 2D 坐标 / `points3d` / `elevation` 一致；
  mm ×1000；三种图层模式图层数）；
- 服务端：`examples/bio-demo-web/src/dxf-export.test.ts`（13 项：成功且字节
  可被 `read_drawing` 读回、锁定只读、选择范围、未知 id、mm、三种图层、
  缺内核 503、缺 `write_dxf` 503、写失败 422、错误参数、空模型 422）；
- 客户端：`client/test/dxf-export-dialog.test.js`（14 项）+ `file-commands.test.js`
  （命令注册 9 条、payload / 下载 / 无对话框）；
- 真机验收：`docs/ui-mockups/real/p117-acceptance.mjs`（**109/109 PASS**，
  截图 p117-01…05，日志 `p117-verify-log.txt`）；
- 交付说明：[P6.4 DXF 导出交付](../archive/deliveries/p6.4-dxf-export-delivery.md)。
