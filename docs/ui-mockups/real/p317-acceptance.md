# P317：draft-rs schema 补足（块 / 布局视口 / 外部参照 / 编组 / DIMENSION）

> 分支 `feat-draft-schema`（基于 `main@b86e0fc8`）；sibling 仓库
> `draft-rs` 分支 `feat-dxf-schema-p317`。
> 真机验收脚本 [`p317-acceptance.mjs`](p317-acceptance.mjs)，日志
> [`p317-verify-log.txt`](p317-verify-log.txt)，截图
> `p317-01-blocks-layout.png`（`*.png` 已被 `.gitignore` 忽略，不入库）。

## 起因

P314 把块 / 布局视口 / 外部参照 / 编组 / DIMENSION 都做成**会话级能力**并明确置灰，
原因是 draft-rs 的扁平契约只有模型空间图元：

| 对象 | P314 的禁用原因（原文） |
|---|---|
| 块 | `draft-rs 没有读写 DXF BLOCK/INSERT 表的能力：不能创建或插入块（不伪造块定义）` |
| 布局 / 视口 | `draft-rs 没有读写 DXF LAYOUT / VIEWPORT 读写能力，保存只写模型空间` |
| 外部参照 | `参照不写 DXF（draft-rs 无 XREF 表）` |
| 编组 | `编组是当前会话选择集，保存不写编组` |
| 标注 | `draft-rs 没有 DXF DIMENSION（读入落在 other、写出报"类型不支持"）` |

P317 把上面五类对象落进 **draft-rs 的读写 schema**，bio 侧随保存/打开真实持久化。

## 1. draft-rs：DXF schema 扩展

新增顶层 `blocks` / `layouts` / `xrefs` / `groups`，新增 kind
`insert` / `dimension` / `viewport`，图元通用字段增加 `layout` / `blockName` /
`scale` / `rotation` / `attributes` / `dimType` / `textPoint` / `measurement` /
`style` / `attachment` / `textRotation` / `width` / `height` / `viewCenter` /
`viewHeight` / `viewportId` / `locked`。字段表与限制见 draft-rs 的
`docs/dxf-flat-contract.md`。

关键口径：

- **块定义与模型/图纸空间分离**：`blocks[].entities` 只属于块，不混进顶层
  `entities`；顶层图元用 `layout` 标明图纸空间归属。
- **编组成员是顶层 `entities` 的下标**（不是 DXF 句柄）：句柄在写出时会重新
  分配，下标在「读入 → 写出 → 再读入」里稳定。
- **外部参照**：xref 块 + 第一个 INSERT 的变换进 `xrefs[]`，不再重复出现在
  `entities`；xref 块也不进 `blocks`。
- **布局**：读 `LAYOUT` 对象（纸张尺寸/制表顺序），视口是纸张空间的
  `VIEWPORT` 图元；id=1 的「整体视口/纸框」不输出。
- **DIMENSION**：至少线性/对齐；三个定义点 + 子类型 + 实测值/文字/样式进契约。
- 写出一旦给了 `layouts`，输入没声明的默认 `Layout1` 会被移除（不会凭空多一页）。

### 明确不支持（如实报告，不静默）

| 项 | 行为 |
|---|---|
| DIMENSION 的 `radius` / `diameter` / `angular` / `ordinate` / `arc` / `largeRadial` | 读入归 `other` 并计入 `skipped`；写出**报错** |
| MTEXT / SPLINE / ELLIPSE / LEADER / 3D 实体等 | 读入 `other` + `skipped`；写出报错 |
| 块定义的动态块参数 / 可见性状态 | 不进契约（按普通块保留几何） |
| xref 多重插入 | 只保留第一个 INSERT 的变换 |
| xref **卸载（unloaded）位** | DXF 的 BLOCK_RECORD 无等价位（DWG 的 `is_loaded` 不在 DXF）；删除是会话级，重开后参照自动加载 |
| 布局纸张尺寸 | 取自文件 PlotSettings；未写时为 0（不猜） |
| DWG 写出 | 仍不支持（只写 DXF R2000/ASCII） |

## 2. bio：契约与二维插件

- `@building-in-one/bio-draft`：`DraftDocument` / `DraftSaveInput` 增加
  `blocks` / `layouts` / `xrefs` / `groups` 与上述图元字段；畸形字段逐项降级，
  越界编组成员过滤（不抛异常）。
- 演示服务：`/api/draft/open`、`/api/draft`、`/api/draft/xref` 返回新字段；
  `/api/draft/save`、`/api/draft/save-as`、`/api/draft/save-to` 原样透传。
- 客户端（`bio-plugin-cad`）：
  - **块**：`创建块`（选中 → 块定义 + INSERT 替换）/ `插入块`（点插入点 → 选块名）/
    `炸开`（按插入变换展开成普通图元）；块按钮不再置灰。
  - **布局/视口**：布局与视口随保存写入 LAYOUT/VIEWPORT，重开后页面、视口矩形、
    比例、模型视图中心复原；用户视口编号从 2 开始（1 保留给 DXF 纸框）。
  - **布局导出**：`导出布局` 按钮可用，真实写 DXF 并下载（含 LAYOUT/VIEWPORT）。
  - **外部参照**：附着/管理/重载/卸载/绑定；参照表（路径/名称/插入点/比例/
    旋转）随保存写入 DXF；被参照文件的几何不合并（要合并用「绑定」）。
  - **编组**：写入 ACAD_GROUP 字典，重开后仍可按名选择。
  - **标注**：线性/对齐落成真实 `dimension` 图元（显示几何由
    `client/dimensions.js` 按定义点现算，不写进图元）；半径/直径/角度仍落成
    LINE/ARC/TEXT（schema 暂不支持那些子类型）。
- AI 工具：新增 `cad.blocks` / `cad.block_create` / `cad.block_insert` /
  `cad.block_explode` / `cad.export_layout`（2D 与 3D 的块工具名不冲突）；
  `cad.annotate` / `cad.group` / `cad.layouts` / `cad.xref_*` 文案更新。
  手册 `docs/ai-tools/cad-2d.md` 同步，`check:ai-tools` 覆盖 **250 工具 / 15 主题**。
- 无 CAD 内核：`struct` 等不装 CAD 的 profile 下 `/api/draft/*` 仍返回
  **503**（`没有装配 CAD 插件`），不静默降级。

## 3. 验证

### draft-rs

- `cargo test --workspace`：**75 通过 / 0 失败**（新增 `tests/schema_blocks.rs`
  9 条：块+INSERT+属性 / 布局+视口 / 外部参照 / 编组 / 线性+对齐 DIMENSION /
  二次往返稳定 / 不支持类型显式报错）。
- `pkg`（`draft_io`）与 `pkg-geom`（`draft_geom`）wasm 已按仓库脚本重建；
  `node scripts/wasm-smoke.mjs` 通过（含 P317 全链路 + 二次往返 + 报错）。
- 新 wasm 体积：**3.17 MB**（`pkg/draft_io_bg.wasm`）。

### p317 真机

`node docs/ui-mockups/real/p317-acceptance.mjs`：**83/83 PASS**
（`cad-only` profile、真实 Chromium、真实文件落盘；0 pageerror /
0 非预期 console error / 0 原生 dialog / 0 非预期 4xx-5xx）。

覆盖：块定义/插入/炸开、布局与视口增删查改 + 比例、布局导出、外部参照
附着/卸载/重开/重载/绑定、编组持久化、DIMENSION 往返、DXF 字节校验
（BLOCK/INSERT/LAYOUT/VIEWPORT/GROUP/DIMENSION）、不支持图元 422、无 CAD
profile 的 503。

### 回归记录

| 脚本 | 结果 | 说明 |
|---|---|---|
| `p314-acceptance.mjs` | **149/149 PASS** | P314 的二维 10 项全量回归。其中 5 条断言按 P317 的新能力更新过：块按钮置灰 → 可用/给可操作原因、导出布局置灰 → 布局空间可用、线性/对齐标注 = 多个真实图元 → 一个真实 DIMENSION、AI 工具 57 → 62、只读工具集合加入 `cad.blocks`、布局删除按"文件已有布局"的相对数量断言 |
| `p289-acceptance.mjs` | **105/105 PASS** | 三维曲面命令行提示（arch-scheme） |
| `p294-acceptance.mjs` | **62/62 PASS** | gizmo 与 DXF 曲线交换（arch-scheme） |
| `p235-acceptance.mjs` | **73/73 PASS** | BiO 品牌/外壳回归 |

日志：`p314-verify-log.txt` / `p289-verify-log.txt` / `p294-verify-log.txt` /
`p235-verify-log.txt`（均在 `docs/ui-mockups/real/`）。

### bio 工程门禁

- `pnpm run build`、`pnpm run typecheck`、`pnpm run check:styles`、
  `pnpm run check:ai-tools` 全 0。
- `node --test packages/bio-plugin-cad/test/*.test.js`：284/284；
  `packages/bio-plugin-cad/src` + `packages/bio-draft/src` 单测同步更新
  （新增 dimensions/blocks 纯逻辑测试与 bio-draft schema 契约测试）。

## 4. 已知边界

- 布局的「图纸空间图元」（标题栏、表格线）会读入并参与保存，但二维编辑器里
  只在布局空间按纸面坐标绘制；不在视口内。
- xref 卸载是会话级（DXF 无等价位，见上表）。
- 标注与几何**不关联**（DIMASSOC=0）：改几何后文字不自动更新。
- 块定义的非等比缩放下，圆/弧半径取 `|sx|`、`|sy|` 的平均（2D 编辑器不引入
  ELLIPSE 图元）。
- 动态块参数、多重插入、3D 实体仍未进契约。

## 5. 提交

draft-rs（`feat-dxf-schema-p317`，2 条）与 bio（`feat-draft-schema`，3 条）
**分开提交**，共 5 条中文 commit；未 push / 未 merge。

> `pkg/` 与 `pkg-geom/` 在 draft-rs 是 `.gitignore` 的构建产物，wasm 不随
> commit 入库；重建命令见 draft-rs README（wasm-pack，Node 目标）。
