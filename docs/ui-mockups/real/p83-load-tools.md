# 荷载三入口：节点荷载 / 框架荷载 / 面荷载

- **分支**：`feat-load-tools`（基线 `main@7f08e99`）
- **提交**：`6ac6bbf`（代码与测试）、`本提交`（验收文档与截图）
- **真机验收**：77 / 77 通过（端口 5160，Playwright Chromium，工作区 `/tmp/p83-workspace`）
- **测试**：见文末「验证数字」

## 一、三条命令契约

同一 `load` 标签页、同一 `apply` 分组、三个大按钮（`size: 'large'`），不再保留旧的单一
`struct.load.apply`（没有重复/失效按钮）：

| 命令 id | 标题 | order | `initialType` | `lockType` | 对话框 id |
|---|---|---|---|---|---|
| `struct.load.apply.nodal` | 节点荷载 | 20 | `nodal` | `true` | `struct-workbench.loads.apply.nodal` |
| `struct.load.apply.frame` | 框架荷载 | 21 | `line` | `true` | `struct-workbench.loads.apply.frame` |
| `struct.load.apply.surface` | 面荷载 | 22 | `surface` | `true` | `struct-workbench.loads.apply.surface` |

- 三条命令都要求数据源提供 `document` / `saveLoad` / `savePattern`；缺接口时**三条都禁用**并
  给出缺哪个端点（不打开注定保存失败的窗口）。
- 都经 `guardModelEdit(..., 'dialog-save')`：锁定态在命令入口就拦住，零请求、给可读提示。
- 目标从 `store.state.selection` 原样交给对话框解析（见下节）；`onChanged` 调 `store.refresh()`，
  保存链路仍是既有 `POST /api/struct/loads`（样式、锁定守卫、撤销/重做、document-changed 全部复用）。
- `struct.load.remove` 从 order 21 退到 **23**，仍在同一组末尾，避免与三个施加按钮抢序号。
- 三个入口各用**独立对话框 id**：平台对同一 id 的 `openDialog` 只把旧窗口提到最前，不会按新命令
  重建类型；独立 id 保证「点节点荷载不会看到上次的框架荷载窗口」。底栏编辑既有荷载仍用通用 id。

## 二、对话框行为

`openLoadEditorDialog(api, { initialType, lockType, target, initial, ... })`：

- `initialType` 只在**新建**时生效：决定草稿类型、预填目标、可施加构件列表与标题。
- `lockType: true`：类型行改为只读展示「节点荷载 / 框架荷载 / 面荷载（本入口固定类型）」，
  **不渲染**类型单选按钮；`switchType()` 也显式 `return`。窗口标题就是该类型名。
- 编辑既有荷载（`initial`）时忽略 `lockType`，类型由那条荷载决定，标题「编辑荷载」。
- 文件尺寸/布局、键盘/焦点、样式选择、数字单位换算、错误行、footer 行为全部保持原样；
  服务端错误仍原样显示在 footer 且不关窗。
- 空列表按类型给可操作提示：
  - 面荷载：「当前文档没有可施加面荷载的面构件。请先在「建模」页创建面。」
  - 框架荷载：「当前文档没有可施加框架荷载的框架构件。请先在「建模」页创建框架。」
  - 节点荷载：「节点荷载只能锚在框架或面的端点（i/j），体块与孤立节点不支持…」
  下拉与目标说明里都显示同一句，提交按钮由既有校验禁用。
- 目标从选中对象预填；选中对象不兼容时**预选第一根可施加构件**并在目标下方显示说明
  （例：选中面点「框架荷载」→「当前选中的是面 #1，不能施加框架荷载；已预选第一根可施加的构件」），
  下拉里只有该类型的构件，绝不会把面写进 line 荷载的 `member`。

## 三、节点荷载的端点规则（`client/load-target.js`）

文档层 `NodalLoad` 只锚在**构件端点** `(member, end: 'i' | 'j')`：

| 选中对象 | 行为 |
|---|---|
| 构件 | 预填该构件；位置下拉仍让用户选 i/j |
| 派生节点 | 找该节点上的全部 `(member, end)` 锚点，按 **member id 最小**（同 id 时 i 优先）规范化，并在目标说明里写出来源节点、共享端点数、规范化结果 |
| 支座 | 沿用支座的 `(member, end)`（同为构件端点锚定） |
| 孤立节点 | 不预填任何构件，红字说明「孤立节点不进分析 IR，不能施加节点荷载（NodalLoad 只能锚在构件端点 i/j）」；提交禁用 |
| 连接（Link） | 不预填，说明连接不是构件、应选两端构件 |
| 构件中间控制点 / 面的非端点角点 | 不预填，说明文档层只能锚在 `points[0] / points[last]`，请先打断构件或改选端点 |
| 截面 / 材料 / 荷载行等非几何选中 | 预选第一根可施加构件并提示"选中对象不是构件，请确认目标" |

- 用户**手工**改选目标/端点后，选中对象给的预填说明会清除；但"当前端点与其它构件共节点"的
  提示是**现算**的：若当前端点不是规范锚点，会写出 member id 最小的那个端点，并说明同一节点只应
  有一条节点荷载声明（校验器 `nodal-load-conflict`），但**不静默改写**用户明确选中的构件。
- 节点→端点的规范化使用与派生层同一套 `nodeKey` 量化（`client/nodes.js`，1 µm 容差）。

## 四、中文标签与 i18n

- 用户可见名称统一：`LOAD_TYPE_OPTIONS`、三条命令标题、对话框标题/只读类型行、
  下拉空列表、错误消息、底栏荷载表「类型」列全部使用「节点荷载 / 框架荷载 / 面荷载」。
- 旧文案同步：「线荷载只能施加在框架构件」→「框架荷载…」；「集中力只能锚在构件端点」→
  「节点荷载…」；「集中力分量不能为 0」→「节点荷载的分量…」。
- 新增 i18n key（中英成对，英文 `// needs-review`）：
  - `workbench.load.apply.{nodal,frame,surface}`、`workbench.load.type.{nodal,frame,surface}`
  - `workbench.loads.type-locked` / `.type-locked-hint`
  - `workbench.loads.choose-target` / `.target-required`
  - `workbench.loads.no-compatible.{nodal,line,surface}`
  - `workbench.loads.target.{incompatible,not-member,member-missing,node-normalized,node-member,node-missing,node-solid,node-not-endpoint,node-link-only,node-not-applicable,isolated,link,support-missing,shared-endpoint,shared-canonical,surface-nodal}`
- 清理孤儿：`workbench.loads.no-compatible-members`（被按类型的 key 取代）中英都删除。
- `LOAD_TYPE_OPTIONS[].label` 用 getter 现取 `t()`，切语言后重开窗口不会停在启动语言。

## 五、真机验收（`p83-acceptance.mjs`，77 / 77）

1. 荷载页三个大按钮顺序/标题正确，旧 `struct.load.apply` 不存在；截图 `p83-01-load-buttons.png`。
2. 门式刚架右柱顶节点 [6,0,4]（节点 #4，由 B2 #3 j 端与 C2 #4 j 端共享）→ 节点荷载：
   标题/只读类型行正确、无类型单选、目标规范化为构件 #3 j 端、说明含「member id 最小」；
   保存后文档 `恒载样式` 新增 `{kind:'nodal',member:3,end:'j',components:{fz:-50000}}`，
   底栏荷载表可见；Ctrl+Z / Ctrl+Y 各一次（各 1 次对应请求）。
3. 选中梁 B1 → 框架荷载：目标 #2、单位 kN/m、坐标系固定局部；保存
   `{kind:'line',member:2,direction:'local-z',q:-10000}`，撤销/重做。
4. 切四边简支板，选中板 #1 → 面荷载：目标 #1、单位 kN/m²；保存
   `{kind:'surface',member:1,direction:'local-z',q:-2000}`，撤销/重做。
5. 同一选中面点「框架荷载」：对话框标题正确、目标预选边梁 #17、下拉无面构件、提示
   「面 #1 不能施加框架荷载」，取消后零保存请求。
6. 锁定模型：三条命令都不开对话框、零保存请求，各自给「模型已锁定…」提示。
7. 用 API 打开一份 `isolatedNodes: [[10,10,10]]` 的文档 → 模型树出现孤立节点 #1 →
   点「节点荷载」：窗口打开但目标为空、红字说明「孤立节点不进分析 IR，不能施加节点荷载」、
   提交禁用。
8. 全程控制台 0 error；真实写文档（`/api/struct/state` 回读校验），没有伪造保存成功。

截图：`p83-01-load-buttons.png`、`p83-02-node-load.png`、`p83-03-frame-load.png`、
`p83-04-surface-load.png`、`p83-05-undo-redo.png`；日志：`p83-verify-log.txt`。

## 六、验证数字

- `pnpm test`：exit 0
  - `packages/*/src/*.test.ts`：2672 条（2649 通过 / 23 跳过；基线 2671）
  - `packages/*/test/*.test.js`：259 条
  - `bio-plugin-struct-workbench/client`：756 条（基线 736，+20）
  - `examples/bio-demo-web`：470 条
- `pnpm typecheck`：exit 0
- i18n 覆盖率（`node scripts/i18n-coverage.mjs packages/bio-plugin-struct-workbench/client`）：
  78.8%（≥ 62.4%），中英 key 集合一致
- `node scripts/check-joint-node-wording.mjs`：通过（模型实体写「节点」）

## 七、遗留 / 明确不做

- **孤立节点**：`isolatedNodes` 只作绘图锚点、不进分析 IR，**不提供**节点荷载入口；
  要施加请先把节点连到构件上。
- **任意结点 / 跨中 / 按比例**：文档层 `NodalLoad` 只能锚在构件首/末端点，跨中需先把构件打断；
  界面把跨中/按比例显式标注为不可用（不静默映射到 i 端）。
- **全局方向线荷载**：框架荷载仍只支持局部 y/z（派生层拿不到单元局部轴）；全局方向在入口即拦下。
- **面的节点荷载**：文档层只能锚在 `points[0] / points[last]`（四角点的第 1/3 个），
  另外两个角点无法表达；对话框对选中的面显示这条限制。
- **批量施加**：一次只施加一条；批量/复制到多个目标未做。
- **面行为 `none` 的只导荷面**：面荷载可施加，派生按导荷规则传给周边框架；节点荷载在只导荷面上
  没有实际意义（面不派生单元），当前入口仍允许选择该面并会显示端点规则提示，属于后续可收紧点。
