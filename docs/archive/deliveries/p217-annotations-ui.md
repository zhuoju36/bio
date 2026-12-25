# P217 注释 UI / 渲染 / 只读测量

> 状态：**完成（2026-11-29）**
> 关联：[p213-ribbon-tabs.md](p213-ribbon-tabs.md)、P216 注释文档层（`packages/bio-geo/src/types.ts`、`packages/bio-geo-model/src/store.ts`）。
> 验收脚本：[`ui-mockups/real/p217-acceptance.mjs`](../../ui-mockups/real/p217-acceptance.mjs)；日志 [`p217-verify-log.txt`](../../ui-mockups/real/p217-verify-log.txt)。

## 1. 结果

「注释」页从 P213 的空态页变成 **4 组 / 7 条命令**，CAD 命令总数 116 → 123，
功能区总数 119 → 126（含 3 条宿主命令；P221 的两条 NURBS 节点命令保留）。

| 组 | 顺序 | 命令 id | 交互 |
|---|---|---|---|
| 尺寸 | 1 | `cad3d.annotate.dimension` | 点选 2 个点 → `annotation-dimension` 对话框（offset dx/dy/dz 默认 0/0/0.5、precision 0..6、textOverride 可选） |
| 文字 | 2 | `cad3d.annotate.text` | 点选 1 个点 → `annotation-text`（text 1..512、height 默认 0.25 m、rotation 度默认 0） |
| 符号 | 3 | `cad3d.annotate.leader` | 连续点选 ≥2 个点，Enter / 双击 → `annotation-leader`（text、height） |
| 符号 | 4 | `cad3d.annotate.level` | 点选 1 个点 → `annotation-level`（textOverride、precision） |
| 测量 | 5 | `cad3d.annotate.measure-distance` | 只读：点选 2 点，提示/面板显示距离 |
| 测量 | 6 | `cad3d.annotate.measure-angle` | 只读：点选 3 点（第二点为顶点），显示夹角 |
| 测量 | 7 | `cad3d.annotate.measure-area` | 只读：连续点选 ≥3 点，Enter / 双击，显示多边形面积 |

- 创建统一走 `POST /api/geo/objects`（kind = `linear-dimension` / `text` / `leader` / `level`），
  **服务端一次公开写 = 一条 undo**，成功后服务端返回的 id 被自动选中。
- 更新/删除走既有 `session.update` / `session.remove`：属性面板「编辑标注…」复用同一个
  参数对话框（预填、`session.update` 一条 undo）；删除用编辑页既有「删除」命令，撤销即恢复。
- 图层/style 不在对话框里重复选择：`createAnnotation` 使用当前图层，style 由服务端默认；
  图层可见/锁定、对象隐藏/隔离沿用 P200/P171 的既有语义。
- 点数不足时命令禁用，`disabledReason` 写明“需要几个点、当前几个、先用点…创建”；
  失败原文由对话框错误条或 toast 原样透出，校验失败零写入。
- 只读测量不写文档、不占 undo：结果写入客户端测量状态（面板「只读测量」区）+ 视口窄条提示。

## 2. 视口渲染（MVP）

`geo-viewport.js` 在既有 three 覆盖层里新增注释层，数据由
`geo-model.js#buildDrawData` 的 `annotations` 数组提供（纯函数层，Node 可断言）：

| 注释 | 画法 |
|---|---|
| 线性尺寸 | 两条尺寸界线（测量点 → 尺寸线端点）、尺寸线（两端 + `offset`）、两端 45° 短斜线、尺寸线中点标签（`resolveAnnotation.text`，默认 3 位、可覆盖） |
| 文字 | 锚点处 Sprite 文本，字高 = 文档 `height`（米），支持 `rotation` |
| 引线 | 相邻顶点连线 + 首点小十字 + 末端标签（按字高抬起 0.7×h） |
| 标高 | 锚点处闭合小三角 + 标签 `Z=<值> m`（`textOverride` 时原样显示） |

关键取舍：

- **文字尺寸**：文字/引线按文档字高（世界米）缩放，并保证远缩放时屏幕高度不低于
  10 px；尺寸/标高没有 `height` 字段，固定 **14 px** 屏幕字高，任何缩放下都可读。
  相机变化时只重算 Sprite 的 `scale`，不重建纹理。
- **文字纹理**：`CanvasTexture` 按文字内容缓存（上限 300 条），文档/选择重建只重挂
  Sprite；覆盖层销毁时才释放纹理，满足“≤200 条注释、不每帧重建纹理”。
- **可读性**：Sprite 始终面向相机，`depthTest:false` 让标签盖在尺寸线/三角之上；
  `depthWrite:false` 避免半透明面把字切掉。
- **旋转**：文档 `rotation` 是绕文字平面法向的角度；MVP 映射为 Sprite 的屏幕内旋转
  （见 §5 偏差），文字仍始终面向相机。
- **拾取**：注释线段进入 `pickables`（Raycaster 命中后按 `GEO_PICK_PRIORITY` 与曲线同级，
  点仍压过注释），标签 Sprite 单独可拾取；屏幕空间拾取（无 three 的单测路径）也按
  线段/标签锚点命中。文字标签中心抬起 0.7×字高，避免与引用点完全重叠导致点对象
  总是抢走点击。
- **隐藏/锁定/选中**：`buildDrawData` 跳过隐藏对象；锁定对象置灰、降透明、不可选
  （点标签会返回 `locked:true` 由命令层提示）；选中时线段与标签换成 warn 色。
- **跟随**：不缓存解析结果，每次重建都从引用点重算；移动点后尺寸值、尺寸线、文字
  锚点自动更新（验收覆盖 4.000 → 5.00）。
- **Gumball/变换**：选中注释时 `transformSelectionReason` 与 `rebuildGumball` 都拒绝
  变换，原因写“标注对象不能直接变换；请移动被引用的点（注释自动跟随）”。

## 3. 面板 / 状态栏

- 对象列表新增「注释」分组，行图标/类型名与其它对象一致。
- 属性面板显示：类型、参考点数、测量值（带 m）、显示文字、精度、字高、旋转角、
  尺寸线偏移、覆盖文字、测量点/锚点/引线顶点；并明确「变换」「控制点」不适用原因。
- 注释属性区有「编辑标注…」按钮（`data-action="edit-annotation"`，按 kind 打开对应对话框）。
- 单选注释时状态栏显示 `选中 1（线性尺寸 · 5.00 m）`；多选仍走 `selectionSummary`。
- 只读测量状态在面板独立区（`data-role="geo-measurement"`）显示结果/类型/点数/“不写文档”。

## 4. 测试与验证

| 检查 | 结果 |
|---|---|
| `pnpm run build` | 0 |
| `node --test packages/bio-plugin-cad3d/client/test/*.test.js` | **624 pass / 0 fail**（P217 新增 15：注释解析/绘制/测量 11 + 命令表 4；P221 的 11 条与既有 598 条随 rebase 保留） |
| `pnpm run typecheck` | 0 |
| `pnpm run check:styles` | 新增违规 **0** |
| `docs/ui-mockups/real/p217-acceptance.mjs` | **PASS 94 / 94** 断言（C1 变换选择语义迁移后），0 pageerror / 0 非预期 console error / 0 原生 dialog；截图 `/tmp/p217-01..08-*.png` |
| `docs/ui-mockups/real/p222-acceptance.mjs` | **PASS 97 / 97**（P221 NURBS 节点编辑，rebase 后回归） |
| `docs/ui-mockups/real/p225-acceptance.mjs` | **PASS 62 / 62**（P224 免责声明/导出提示，rebase 后回归） |
| `docs/ui-mockups/real/p212-acceptance.mjs` | **PASS 86 / 86**（main 已迁移 10 标签脚本） |
| `docs/ui-mockups/real/p209-acceptance.mjs` | **PASS 72 / 72**（main 已迁移 10 标签脚本） |

P217 验收覆盖：点数不足禁用原因、注释页 4 组 7 命令/无空态、尺寸标签/线段/数值、
精度/覆盖文字编辑、移动引用点跟随、文字/引线/标高、距离/角度/面积数值与零写入、
隐藏/锁定、保存→新建→打开恢复、删除一条 undo、C1 变换命令的注释非法候选拒绝
（按钮可用、执行期进入选择阶段、零写入、取消恢复选择）。

> 脚本迁移（`fix-legacy-acceptance`）：P249/C1 起变换命令用 `selection` 元数据，
> 选中注释时按钮不再禁用；p217 原“移动命令禁用”断言已更新为当前选择阶段语义
> （94/94），覆盖未删、标准未降。

> rebase 说明：本分支已变基到 main（含 P221 NURBS 节点命令与 P224 合规提示），
> 注释页 7 条追加在原有 119 条之后，P221 的 `insert-knot/remove-knot` 与
> `EXPORT_LEGAL_NOTICE` 均保留；p209/p212 使用 main 的 `ribbon-helper.mjs` 迁移版本。

## 5. 偏差与限制

- **文字旋转**：文档 `rotation`（绕文字平面法向）MVP 映射为屏幕内旋转，不是世界平面
  朝向；要做到后者需要字形几何/贴图平面，留待后续。
- **文字尺寸**：文字/引线按世界字高（下限 10 px），尺寸/标高固定 14 px；没有做
  “按图纸比例自动换行/对齐”，长文本只是单行 Sprite。
- **3dm/glTF 导出**：注释是文档级引用对象，3dm 导出仍只写曲线/曲面/网格，注释不进入
  3dm；保存→重开（`/api/geo/save` + `/open`）能恢复。
- **引线编辑**：编辑对话框只改文字/字高；折线顶点要重新点选创建（P217 不做“编辑时重新
  拾取”）。
- **覆盖文字清空**：P216 补丁不能删除 `textOverride` 字段，编辑时对话框会阻止“把已有覆盖
  文字清空”，提示保留或输入新值。
- **剖切符号**：P213 空态文案里提过“剖切符号”，P217 只实现尺寸/文字/引线/标高与测量，
  剖切符号不在本任务命令清单内。
