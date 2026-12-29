# P282：结构面构件（surface member）绘制与 AI 工具

> **历史记录（v6 口径）**：本文的 `corners` / `points` 是 P282 交付时的 v6 字段；
> v7 起面几何是 `members[].joints`（3 / 4 个 joint id），AI 的 `points` 参数只是
> 创建/显示坐标（ADR-0056）。保留为交付记录。
>
> **2026-12-29 后续修订**：三角面 + `none`（只导荷）已按
> [ADR-0090](../../adr/0090-triangle-load-only.md) 放开；下文“三角面只导荷拒绝”的
> 校验示例只代表 P282 交付时状态。

> 范围：三角形面（3 角点）与四角面（4 角点）的 HTTP 编辑入口、工作台点画、属性面板与 AI 工具。
> 不涉及：曲面壳 / 曲壳、体块创建、面网格编辑器、非共面四角面的"按曲面壳计算"。

## 1. 底层

- 文档层继续用 `kind:'surface'` + `corners`（3 / 4 个点）+ `sectionId`（面截面）+
  `materialId` + `surface.behavior`；`points` 是派生锚点
  `[corners[0], corners[2]]`，不单独编辑。
- `POST /api/struct/members` 的 `create` / `update` 现在接受 `kind:'surface'`：
  - create：`corners`（3 / 4 点；AI / 脚本也可用 `points` 3/4 别名）、`sectionId`、
    `materialId`、可选 `surface.behavior` 与 `name`；
  - update：补丁语义，支持 `corners`（整体替换）、`sectionId`、`materialId`、
    `name`、`surface`；改角点时锚点同步重算；
  - **一条 undo**：create / update / remove 都走同一条 store 命令 + `recordEditRequest`。
- 校验（全部失败零写入）：
  - 角点个数不是 3 / 4、坐标不是有限数；
  - 病态几何：重复点（结点容差 1e-6 m）、零面积 / 共线、四角面自交
    （"蝴蝶结"，按法向主平面投影做二维线段相交）——判据与阈值来自
    `packages/bio-struct-analysis/src/surface-quality.ts` 的**单一实现**；
  - 四角面平面度：单位法向方向余弦 `|e1·e3| > 5e-10` 即拒绝
    （**建模**阈值，比派生 / 内核的 1e-9 更严；旧口径是离面距离
    `max(1e-6, 1e-6·√(2A))` m，与求解不是同一个量）；
  - 截面类别（只能引用 `surfaceSections`）、材料存在、面截面正厚度（`none` 除外）；
  - 三角面 `behavior:none`（45° 屈服线导荷只按矩形四边推导）；
  - update 未改几何时不对旧文档的既有翘曲四角面做严格复检（改材料 / 截面不应被
    几何近似挡住）。
- 既有面构件读取 / 求解不受影响：
  - 完整壳（`shell`）仍允许投影——文档校验在 `|e1·e3| > 1e-9` 时只给
    `member-corners-non-planar` warning（阈值与派生同口径），既有翘曲壳可打开 / 可求解；
  - `plate` / `membrane` 仍拒绝：超 1e-9 在文档校验是 error、派生报
    `surface-warped-unsupported`、内核报 `INCLINED_SURFACE_NOT_SUPPORTED`；
  - 极端内角（<1° 或 >179°）与边长比（>1e4）只给 warning，不阻断建模 / 求解。

> 阈值、分层语义与边界测试见 [P287](p287-surface-quality.md)。

## 2. 工作台 UI

- 「建模」页新增「面构件」组：`三角形面`、`四边形面` 两个命令
  （`struct.model.surface-triangle` / `struct.model.surface-quad`）。
- 视口交互：连续点角点，实时画闭合轮廓并显示面积；三角面 3 点自动进入参数确认，
  四角面点 3 点后可按 **Enter** 完成三角面、点第 4 点成四角面；Esc 取消零写入。
- 参数对话框：面截面 / 材料 / 面行为（三角面不提供 `none`）/ 名称；失败留在绘制态，
  用户改完定义可直接重试；成功后选中新面构件。
- 属性面板：几何页显示角点、面积、法向与只读说明；物理页显示面截面、厚度、
  材料、面行为；「指定」页可改面截面 / 材料 / 行为 / 厚度。
- 选择 / 删除 / 移动沿用现有模式：模型树选中、Delete 删除、`translate` 同时平移
  `points` 与 `corners`；三角面轮廓在 wire 模式可见（3 条边闭合）。
- 填充面模式（filled）仍只支持四角面棱柱；三角面在 filled 模式跳过（默认 wire 不受影响）。

## 3. AI 工具

- 新增 `struct.add_surface_member`：`points`（3/4 角点）、`surfaceSectionId`、
  `materialId`、可选 `name` / `surface`；失败零写入、成功一条 undo。
- 新增 `struct.update_surface_member`：`points` 整体替换角点、`surfaceSectionId`、
  `materialId`、`name`、`surface`；补丁语义。
- `struct.get_member` 返回面构件的 `corners` 与 `surface`；
  `struct.get_document` 的构件摘要返回 `corners` 与 `surfaceBehavior`。
- `struct.delete_members` 对面构件回归通过（默认不级联）。
- 手册：`docs/ai-tools/members-sections-materials.md` 增补 §2b / §3b 与错误码；
  `check:ai-tools` 通过（72 工具 / 10 主题）。

## 4. 真机验收

脚本：[p282-acceptance.mjs](../../ui-mockups/real/p282-acceptance.mjs)（自起 struct profile 服务，端口 5422，
隔离 `/tmp/p282-*`）。

结果：[p282-verify-log.txt](../../ui-mockups/real/p282-verify-log.txt) **86/86 通过**，0 pageerror /
0 非预期 console error。覆盖：

- HTTP 建 / 改 / 删面构件与一条 undo；7 类校验失败零写入；
- 功能区面构件组、三角形面 / 四边形面命令；
- 3 点 / 4 点绘制、面积预览、对话框取消与 Esc 零写入、一条 undo + redo；
- 属性面板角点 / 面积 / 法向、物理页面截面 / 材料 / 面行为、指定页改面截面 / 材料；
- 模型树选择 + Delete 删除、translate 随角点移动；
- AI 建三角面 / 改四角面 / get_member / get_document / delete_members 与 undo；
- 框架两点绘制回归（真实浏览器）。

回归：`p273` 90/90、`p235` 72/72；`pnpm test`（1507 例）全绿；
`build` / `typecheck` / `check:styles` / `check:ai-tools` 均为 0。

## 5. 未支持 / 边界（如实）

- **曲面壳 / 曲壳**：四角面必须共面；非共面只允许作为既有文档的近似（内核投影抹平），
  编辑入口拒绝新建。
- **体块**（`solid`）创建与顶点编辑仍归后续任务，面构件命令不造体块。
- **坐标输入**：本轮只有鼠标 / 网格 / CPlane 吸附；未做对话框坐标键入。
- **属性面板改角点**：几何块只读；改轮廓请重画或删除后重画（HTTP / AI 可改 `corners`）。
- **三角面填充显示**：filled 模式只支持四角面棱柱；默认 wire 轮廓正常。
- **面网格编辑 / 洞口**：不在本轮范围。
