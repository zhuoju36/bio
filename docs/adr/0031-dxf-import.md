# ADR-0031 DXF 导入（P6.1）：按 SAP2000 范式的线 → 框架 / 连接

- 状态：**accepted（P6.1 范围，2026-11-27，用户确认按 SAP2000 范式；同日实现并验收）**
- 关联：ADR-0011（CAD 编辑是基础专业）、ADR-0017（文档层 SI / 定义引用）、
  ADR-0028（构件按维度命名）、ADR-0030（实体单元）
- 交付包：`bio-struct-from-draft`（转换层）、`bio-plugin-struct-workbench`（客户端）、
  `examples/bio-demo-web`（`POST /api/struct/import-dxf`）
- 上游内核：`draft-rs` 的 `draft-io`（wasm，`read_drawing` / `write_dxf`），
  **未改 draft-rs**；验收夹具由 `write_dxf` 生成

## 背景

结构工程师的建模起点经常是建筑/总包给的 CAD 图纸。P6.1 之前 bio 只有一条
"按图层提取梁柱"的窄规则（`extractMembers`：图层 → 梁/柱，一条多段线只取首末
点）。它回答不了真实导入的三个问题：

1. **哪些线要、哪些不要**：一张 DXF 里有轴线、标注、填充、图框、家具；
2. **图纸单位与标高是什么**：CAD 里 1 个单位可能是 mm、cm、m、in、ft；
   P6.1 的图纸是二维的，构件标高只能由用户声明；
3. **图纸本身不精确**：梁柱结点常差几毫米到几英寸，需要可控的端点合并。

SAP2000 的 DXF 导入是成熟范式（CSI 文档，已核对）：**两步声明**——
先给全局向上轴与绘图单位，再给五类目标对象各一张图层勾选列表
（Frames / NLLinks / Shells / Solids / Special Points）；导入只建几何，
截面 / 材料后置。本 ADR 记录 bio 的取舍。

## 决策

### D1 两步声明：单位 + 图层映射（P6.1 先做线）

请求体（`POST /api/struct/import-dxf`）：

```jsonc
{
  "action": "preview",                  // 或 "apply"
  "file": { "name": "plan.dxf", "dataBase64": "…" },
  "rules": {
    "units": "mm",                      // mm | cm | m | in | ft（缩放到米）
    "snapTolerance": 0.001,             // 模型单位 m，默认 1 mm
    "arcSegments": 16,                  // 整圆离散段数
    "layers": {
      "梁": { "target": "frame", "z": 0, "sectionId": 6, "materialId": 5 },
      "节点": { "target": "link", "z": 0, "stiffness": [0,0,1e6,0,0,0] }
    }
  }
}
```

- **未列出的图层默认 `ignore`**——"不认识的东西不导入"是缺省，不需要用户先
  勾掉全部非构件层；
- 图层名按**小写归并**（DXF 图层名不区分大小写，AutoCAD 的约定）；
- `z` 是**该图层构件的标高（米）**：P6.1 不含真实 Z，用户声明多少就是多少，
  **不猜**。`target` 非 `ignore` 时缺 `z` 是显式错误。

> P6.1 只暴露一张"图层 → 目标"表（frame / link / ignore），不是 SAP 那种
> 五类对象各一张勾选列表：面与 Special Points 不在本轮范围（见 §偏差），
> 用一张表能表达同一件事且不会让用户以为"勾了 Solid 就能导入实体"。
> 未来加面/体块时，新增的是同一张表里的目标类型（`surface` / `solid`），
> 不是第二套导入流程。

### D2 图元映射

| DXF 图元 | P6.1 行为 |
|---|---|
| `LINE` | 1 根框架 |
| `LWPOLYLINE` | **逐段**成框架（含闭合段） |
| `ARC` / `CIRCLE` | 按 `arcSegments` 离散成首尾相接的框架，报告最大弦高误差（米） |
| `POINT` / `TEXT` / 其它（HATCH / SPLINE / 3DFACE / POLYLINE3D / 块…） | `skipped`（带图层 / 原始类型 / 原因），不静默丢弃 |

**多段线逐段**修掉了旧 `endpoints()` 只取首末点的缺陷：一条 L 形多段线是
两根梁，不是一根斜梁。几何拆分现在只有 `segments.ts` 一份实现，旧的
`extractMembers` 与新的 `planDxfImport` 共用。

**闭合多段线**：DXF 有两种表达——重复首顶点、或用 `closed` 标志。
`bio-draft` 的契约当前只透出顶点（`rawType` 为 `LWPOLYLINE`，无闭合标志），
所以 P6.1 依赖"重复首顶点"这一惯例：顶点 `A,B,C,A` 天然产生 `C→A` 闭合段。
用 `closed` 标志且不重复顶点的文件会少一段——**这是契约缺口，记在 §偏差**。

### D3 同层冲突与属性

- 同一图层（大小写不同）被同时声明成 `frame` 与 `link` → **frame 优先**
  （SAP2000 规则），并记 note。P6.1 不涉及 Frames vs Solids。
- `sectionId` / `materialId` 是**定义引用**：没给就留空 + note（派生会
  fail-closed），**不编尺寸、不编材料**；
- `link` 图层**没有刚度是显式错误**（`dxf-stiffness-missing`）：六个 0 表示
  "六个分量都不连接"，静默取 0 会建出一条什么都不连的连接；全 0 同样报错
  （`dxf-stiffness-all-zero`）。刚度口径与文档层一致：k1..k3 平动 N/m、
  k4..k6 转动 N·m/rad，全局坐标。

### D4 容差：确定性端点聚类 + 完全重复去重

- 默认 `snapTolerance = 0.001 m`（1 mm），即 SAP2000 的 Auto Merge Tolerance
  默认值；默认 `arcSegments = 16`。
- 聚类必须**确定性**：同一份图纸两次导入给出逐位相同的计划（撤销后重导、
  预览与应用对比都依赖它）。实现是"排序 + 网格邻域扫描 + 并查集"，代表点取
  簇内**源顺序最前**的端点，全程没有随机、也不依赖 Map/Set 迭代序。
- 聚类后所有端点写成**同一坐标**（否则派生按 `nodeKey` 合并时仍是两个结点）。
- `snapPairs` 的定义是"**最终坐标确实被改变**的端点数"：严格重合的端点
  （多段线相邻顶点、圆弧接缝、共结点的两根梁）不计数——否则 1 mm 容差会
  报出上百对，用户无法判断图纸到底偏得厉害不厉害。
- 完全重复的段（同层 + 同目标 + 两端点重合，反向也算）只保留源顺序第一条，
  `duplicates` 计数；不同图层 / 不同目标不算重复。
- 零长度段（< 1e-9 m）跳过并点名；**吸附之后**两端重合的段单独报
  `zero-length-after-snap` 并提示把容差调小（这是"容差大于真实段长"的典型症状）。

### D5 预览 / 应用：服务端重算 + 写入前校验候选文档

- `preview` **只算不写**（锁定态也可用——只读操作照常）；
- `apply` 用**同一份 payload 重新计算**（不信任客户端预览的计数与坐标），
  再拼出"当前文档 + 新增构件 / 连接"的**候选文档**交给
  `validateProjectDocument`；有 error → **422 列 issues，一个字节都不写**。
  常见拒绝原因：`sectionId` / `materialId` 指向不存在的定义、端点重合、id 冲突。
- 写入用**一次** `service.edit()` 包住 `store.transaction("导入 DXF…")`：
  N 根构件 + M 条连接落在同一条命令里，路由层只在写入成功后压一步历史 →
  **一次撤销全撤**（验收里"26 构件 + 1 连接 → 一次撤销回到 4 构件"）。

### D6 内核可缺失：导入是唯一依赖

DXF 解析需要 draft-rs 的 `draft_io.js`（wasm）。路径按
`DXF_MODULE` → `DRAFT_MODULE`（CAD 插件已在用后者）**在请求时**解析：

- 没配置 / 路径不存在 → 该端点 **503** 并给出"怎么构建（wasm-pack build
  --target nodejs）、怎么配（DXF_MODULE=/绝对路径/pkg/draft_io.js）"；
- **struct 启动不因此失败**：只有「导入 DXF」这一条命令需要这个内核。
  验收里专门起一台没有 `DXF_MODULE` 的服务：`/api/profile`、`/api/state`、
  打开文档全部正常，导入返回 503。

### D7 界面：功能区命令 + 两步对话框

文件页新增「导入 DXF…」（紧跟「导入…」，同一个"导入"组）：

1. 选 `.dxf`（浏览器读 ArrayBuffer → base64，20 MB 上限）；
2. 先发一次"空映射表"的 `preview` 读回**图纸真实图层表**（服务端只多给一份
   统计，没有第二条代码路径），再让用户填目标类型 / 标高 / 截面 / 材料 / 刚度；
3. 「预览」显示计数、按层统计、skipped 分类、弦高误差、notes；
4. 「确认导入」发同一份规则（服务端重算）→ 一次撤销可回退。改任何参数都会
   清掉"已预览"状态，必须重新预览——防止用户按一组数字确认、实际写入另一组。

锁定 / 求解中：命令入口按仓库既有做法给可读原因并拒绝（不灰掉按钮——灰掉
会被读成功能缺失）；对话框里「确认导入」禁用并说明。样式只用 `--bio-*`
token（`DXF_STYLES` 经 `api.injectStylesOnce` 注入），i18n 中英成对。

## 偏差（明确不做 / 做不到）

1. **2D、没有真实 Z**：`bio-draft` 的契约是二维（`DraftEntity.points` 只有
   x/y），`write_dxf` 写出的 Z 也是 0。P6.1 的构件标高只来自图层映射。
   多标高建模 = 给不同图层映射不同 `z`；**真实 Z / 3D 多段线归 P6.2**。
2. **面 / 特殊点不在 P6.1**：HATCH / REGION / 3DFACE / SOLID 都不转为面或
   体块，只进 `skipped`。Points → NLLinks 的"特殊点"语义（SAP 的 Special
   Points）同样不做：P6.1 只有"线 → link"（P6.3）。
3. **闭合多段线依赖重复首顶点**：`bio-draft` 没有透出 `closed` 标志，用标志
   表达闭合的文件会少最后一段。建议 draft 契约补 `closed?: boolean`
   （P6.2 的输入层工作，不在本轮改 draft-rs）。
4. **DWG 不承诺**：UI 只接受 `.dxf`（DWG 需要用户在 CAD 里另存为 DXF）。
   服务端内核其实能读 DWG，但 P6.1 不承诺单位/DWG 版本矩阵。
5. **不做自动截面 / 材料推断**，不做轴网/标注的语义识别，不做图层名模糊匹配
   （只做大小写无关的精确匹配——猜图层会静默导错）。

## P6.2 / P6.3 边界

| 轮次 | 范围 |
|---|---|
| **P6.1（本 ADR）** | 线 → 框架 / 连接；单位、容差、图层映射、预览、一次撤销、求解可算 |
| P6.2 | 面（3DFACE / HATCH / REGION）→ 面构件；真实 Z 与 3D 多段线；块（INSERT）展开与嵌套；draft 契约补 `closed` |
| P6.3 | 特殊点 / POINT → 连接与支座候选；"五类目标对象各一张勾选列表"的完整 SAP 范式 |

## 错误码（HTTP）

| 码 | 状态 | 含义 |
|---|---|---|
| `dxf-module-missing` / `dxf-module-unreadable` | 503 | 没有可用的 `draft_io.js`（含构建/配置指引） |
| `dxf-file-missing` / `dxf-file-empty` / `dxf-file-base64-invalid` | 400 | 文件字段形态不对 |
| `dxf-file-too-large` | 413 | 原始 DXF > 20 MB（服务端按 Content-Length 先挡） |
| `dxf-units-invalid` / `dxf-snap-invalid` / `dxf-arc-segments-invalid` / `dxf-layers-invalid` / `dxf-layer-*-invalid` / `dxf-stiffness-*` | 422 | 规则不可处理（字段路径在 `error.field`） |
| `model-locked` | 422 | 锁定态 `apply`（含解锁指引；`preview` 不受影响） |
| `dxf-parse-failed` | 422 | 文件不是可解析的 DXF |
| `dxf-candidate-invalid` | 422 | 写入前候选文档校验有 error（列 issues，不写） |
| `dxf-nothing-to-import` | 422 | 没有可写入的构件 / 连接（通常是图层映射没设） |
| `dxf-write-failed` | 422 | store 拒绝（事务已回滚） |
| `capability-missing` | 503 | 当前 profile 没装结构工作台 |

## 验证

- 转换层单测：`packages/bio-struct-from-draft/src/plan-dxf.test.ts`（26 项：
  单位、多段线逐段/闭合、圆弧分段与弦高、吸附、去重、零长、层冲突、缺刚度、
  报告计数、**同输入两次计划逐位相同**）；
- 端点测试：`examples/bio-demo-web/src/dxf-import.test.ts`（15 项：preview 不写、
  apply 一步撤销、锁定、缺内核 503、坏 base64/超限、候选校验 422 不写）；
- 客户端：`client/test/dxf-import-dialog.test.js`（14 项：表单 → rules、
  报告文案、文件读取、DOM 流程、锁定禁用、服务端拒绝展示）；
- 真机验收：`docs/ui-mockups/real/p111-acceptance.mjs`（93 项 PASS，
  截图 p111-01…05，日志 `p111-verify-log.txt`）。
