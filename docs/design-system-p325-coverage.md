# 设计系统 P325：对话框全域覆盖 · 2D 图层色文档化 · CAD3D 错误条统一

> 分支 `feat-ui-phase3-coverage`，基线 `main@e812d8e1`（P319 模式组件之后）。
> 范围三块：**E 对话框**（结构工作台 20 个 `openDialog` → 平台壳、
> CAD3D 内联错误 → 平台错误条、钢结构对话框错误条、焦点归还）、
> **F 2D 图层颜色持久化**（draft-rs 契约 → bio-draft → cad2d 插件 → AI 工具）、
> **C CAD3D CommandDock**（**本轮未做**，理由见 §6）。
> 不改命令/状态语义；颜色、字号、间距全部走 `--bio-*` token。

## 0. 结论

1. **E 完成**：
   - 结构工作台 **23 个文件 / 25 个打开点** 全部经统一入口 `dialog-open.js`
     （有平台壳走 `api.openDialogShell`，旧宿主退回 `api.openDialog`，两者句柄同形），
     业务正文/预览/校验一行未改；
   - `bio-ui openDialog` **补焦点归还**（关闭后焦点回打开它的控件，已卸载/隐藏的
     控件不抢焦点）；
   - CAD3D `geo-dialogs.js` 的 `.bio-geo-inline-error` 在**有平台壳时不创建**，
     错误经适配器写到平台 `role="alert"` 条（`setError`）——20 多个几何对话框
     一个调用点都没改；
   - 钢结构 5 个对话框的 `.bio-steel-error` 同样改为平台错误条（`useDialogError`）。
2. **F 完成**：
   - draft-rs 扁平契约新增 `layerColors: [{name, aci?, rgb}]`，读/写双向；
     索引色保留 `aci`（写回组码 62），真彩色写组码 420；
   - `bio-draft` `DraftDocument.layerColors` + `DraftSaveInput.layerColors`，
     畸形条目降级（丢颜色不丢图层）、旧文档（无字段）为空数组；
   - 2D 视口：颜色真源从会话级 `Map` 变成 `drawing.layerColors`，保存随
     `drawingPayload()` 写出、打开时读入、改色/改名同步文档；
   - AI：`cad.layers` 输出带 `color`，新增 `cad.set_layer_color`（工具表 62 → 63，
     手册 254 → 255 条）；无头 `open_dxf → save_dxf` 也保留颜色。
3. **C 未做（如实）**：`geo-commandline-dock.js` 仍是自建实现。原因与下一步见 §6，
   本轮**没有**给 CAD3D 命令坞抽壳。
   **（P328 已完成迁移）**：富候选与宿主布局契约加在 `bio-ui CommandDock` 上，
   CAD3D 命令坞走壳并保留执行器侧栏；见
   [`design-system-p328-cad3d-commanddock.md`](design-system-p328-cad3d-commanddock.md)。
4. **真机验收**：`p325-acceptance.mjs` **97 / 97 PASS**（三段 profile，
   0 非预期 pageerror / console error），日志 `p325-verify-log.txt`。
5. **测试**：bio-ui 402、bio-draft 18（另 +7 项真实 draft-io 集成，见 §5）、
   cad src 33、cad client 285、struct-workbench client 1130、cad3d client 1152、
   steel client 8。
6. **构建/样式/工具手册**：`tsc -b`、`typecheck`、`check:styles`、
   `check:ai-tools` 全部退出码 0。

## 1. E：对话框统一入口

### 1.1 为什么是"入口"而不是重写正文

P318 已经给了 `api.openDialogShell`（标题/说明/正文/页脚/错误条/尺寸档/焦点/
单实例），但结构工作台 20 来个对话框仍各自 `api.openDialog({...})`。逐个重写
正文的风险远大于收益：`DialogShellHandle extends DialogHandle`，
`body/footer/setError/setOnSubmit/close/onClose` 全部继续可用。

所以新增 `packages/bio-plugin-struct-workbench/client/dialog-open.js`：

```js
export function canOpenDialog(api)            // 壳或旧窗口任一存在
export function openWorkbenchDialog(api, o)   // 壳优先，旧窗口退路，缺能力抛可操作错误
```

调用点只改两处：能力判断 `!canOpenDialog(api)`、打开 `openWorkbenchDialog(api, {...})`。
**`onBeforeClose`、单实例 id、尺寸档、预览/保存回调用原样保留**。

### 1.2 迁移清单（结构工作台）

| 类别 | 文件 |
|---|---|
| 变换类 | `array-dialog.js`、`mirror-dialog.js`、`clone-dialog.js`、`transform-dialog.js` |
| 编组/定义 | `group-dialog.js`、`group-batch-dialog.js`、`definitions-dialog.js`、`combination-dialog.js`、`case-dialog.js`、`case-tree.js`、`response-spectrum-dialog.js`、`time-function-dialog.js`、`mass-source-dialog.js`、`rigid-link-dialog.js` |
| 荷载/求解 | `load-editor-dialog.js`（3 个入口）、`load-commands.js`、`generate-dialog.js`、`solve-dialog.js`（2 个窗口）、`unlock-dialog.js`、`assign-dialogs.js` |
| 文件 | `dxf-export-dialog.js`、`dxf-import-dialog.js`、`s2k-export-dialog.js`、`s2k-import-dialog.js`、`file-commands.js`（另存为/保存确认共 3 个窗口） |
| 树/面板 | `model-tree.js`（空组提示里的定义/时程函数入口） |

`dialog-open.test.js` 钉住三件事：

1. 入口优先级（壳 → 旧窗口 → 抛"没有对话框能力"）；
2. 真实对话框（解锁确认）在**只提供壳**的宿主上能打开、`body/footer/close`
   与旧句柄同形、确认后关窗；
3. **迁移是全量的**：结构工作台客户端里不再存在 `api.openDialog(` 调用，
   且所有经 helper 打开的文件都 import 了它。

### 1.3 焦点归还（bio-ui）

`openDialog` 在窗口挂载/聚焦**之前**记录 `document.activeElement`，关闭时
（`onClose` 之前）还给它。三种情况不抢焦点：没有打开者（程序化打开）、打开者
已离开文档（面板卸载）、打开者被隐藏。回归测试 `dialog.test.ts` 覆盖这三条。

### 1.4 错误条：CAD3D 与钢结构

- CAD3D：`geo-dialogs.js` 新增两个工厂——`createInlineError(doc)`（旧宿主退化）
  与 `createPlatformErrorStrip(handle)`（平台壳）。后者把
  `error.textContent / error.hidden` 映射到 `handle.setError()`，因此
  `wireForm`、各对话框里十几处内联错误写法**一行未改**，DOM 里不再出现
  `.bio-geo-inline-error`；非法输入仍然聚焦出错字段并标 `aria-invalid`。
- 钢结构：`ui.js` 新增 `useDialogError(dialog, error)`，5 个对话框在打开后绑定，
  `.bio-steel-error` 节点被摘掉，错误进平台错误条。

## 2. F：2D 图层颜色从会话级到文档级

### 2.1 draft-rs 契约（独立提交，`feat-layer-colors-p325`）

> **合并顺序**：先合 draft-rs `feat-layer-colors-p325`，再合本分支。bio 侧只读
> `layerColors`；没合 draft-rs 时字段缺省为空数组——功能不报错但**不生效**
> （颜色不会随文件往返）。draft-rs 的 `pkg/` 是构建产物（不入库），本机已按
> README 重建 wasm 供验收使用。

```jsonc
{
  "layers": ["0", "梁"],
  "layerColors": [{ "name": "梁", "aci": 1, "rgb": "#ff0000" }]
}
```

- 读：索引色（组码 62）→ `aci` + 换算后的 `rgb`；真彩色（420）→ 只有 `rgb`；
  `ByLayer/ByBlock/None` 不输出；
- 写：有合法 `aci` 写索引色，否则写 `rgb` 真彩色；名字不在图层表/`rgb` 非法的
  条目忽略，图层与图元照常写出；
- 兼容：旧文件没有颜色 → 没有条目；旧调用方忽略新字段即可。

### 2.2 bio-draft

- `DraftLayerColor { name, rgb, aci? }`；`DraftDocument.layerColors`（与
  `layers` 并行，而不是把 `layers` 改成对象——既有消费者都按 `string[]` 用）；
- `toLayerColors()`：坏名字/坏 `rgb`/重名/越界 `aci` 逐条降级，**不抛异常**；
- `createDraftService().save()` 把 `layerColors` 原样交给后端；
- 旧文档（没有字段）读成 `[]`，UI 回落到默认色板。

### 2.3 cad2d 插件

| 位置 | 迁移前 | 迁移后 |
|---|---|---|
| `viewport.js` 图层色 | 会话级 `Map`，刷新/存盘即丢 | `drawing.layerColors` 为真源，`Map` 只是名字→色的索引 |
| `setLayerColor` | 只写 `Map` | 写文档数组（自定义 RGB 清掉旧 `aci`，语义不混） |
| `renameLayer` | 颜色条目留在旧名下（保存即丢） | 同步改颜色条目的 `name` |
| `drawingPayload()` | 只有 `layers` | 追加 `layerColors`（保存/导出/刷新重开都走它） |
| 图层面板 | 注释写"会话级显示覆盖" | 色块读文档色；注释改为文档数据 |

服务端（demo）`/api/draft/open`、`/api/draft`、`/api/draft/xref` 响应带
`layerColors`；`/api/draft/save`、`/api/draft/save-as` 把请求里的颜色交给
`ctx.cad.save`。

### 2.4 AI 工具与手册

- `cad.layers` 输出新增可选 `color`（`#rrggbb`），渲染文本带颜色；
- 新增 `cad.set_layer_color { layer, color }`（`impact: reversible`），
  文档操作必须可被 AI 调用；
- 无头图纸容器 `DrawingStore` 增加 `layerColors`，`cad.open_dxf` → `cad.save_dxf`
  往返保留颜色；
- `pnpm docs:ai-tools` 重新生成（255 条），`check:ai-tools` 通过；
  `docs/ai-tools/cad-2d.md` 说明"颜色是图纸数据"。

## 3. 不变量

- **业务语义不变**：结构对话框的字段、预览、保存、锁定、单实例 id 全部原样；
  2D 的图层名/当前层/可见性/选择集不受影响。
- **定位器保留**：`data-geo-dialog`、`data-geo-axis`、`data-geo-param`、
  `.bio-geo-dialog-footer`、`.bio-dialog-footer`、`.bio-cad-*`、
  `[data-dialog-id]` 等既有类名/属性全部保留。
- **token**：本轮没有新增裸色值/裸字号；`check:styles` 新增 0。
- **旧宿主退化**：每个调用点都判断能力；缺 `CommandDock`/`PropertyInspector`/
  `openDialogShell` 的宿主仍走原实现（单测替身正是这样跑的）。

## 4. 未迁移 / 限制（如实）

1. **C：CAD3D 命令坞未迁**（本轮决定；**P328 已完成**，见 §6 与
   [`design-system-p328-cad3d-commanddock.md`](design-system-p328-cad3d-commanddock.md)）。`geo-commandline-dock.js`（1122 行）
   的历史/提示/chips/状态/输入/补全要迁到 `bio-ui CommandDock`，但 3D 的
   **候选行是富行**（`data-role="cad3d-commandline-choice"` + 别名/命令 id/标题),
   `bio-ui CommandDock` 的补全只返回字符串；P302 又刻意移除了上方提示行、
   把选项放在右侧 `command-proposals` 栏并用竖分隔条调宽。这些都不是"换壳"
   能覆盖的，需要先给 `CommandDock` 加富候选与侧栏协议，否则会同时破
   P235/P289/P297/P298/P301 的定位器与键盘契约。风险高于本轮收益，**明确报告
   未做**；下一步见 §6。
2. **结构对话框的错误仍各自内联**：本轮只把"打开方式"统一到壳，没有把每个
   对话框里的 `.xx-dialog-error` 改成平台错误条——那会改动 20 多个校验/回调
   路径并牵连既有定位器；壳已提供 `setError`，后续可逐对话框迁移。
3. **图层颜色没有调色板语义**：文档只存 `#rrggbb`（+ 可选 `aci`），没有
   "按图层/按块"这类 DXF 语义；`ByLayer` 图层的颜色不进入 `layerColors`。
4. **索引色 ↔ 真彩色的取舍**：用户在 2D 色板里选的是自定义 RGB，因此写回是
   真彩色（组码 420），不再保留原来的 ACI；反之从 DXF 读到的索引色会保留
   `aci`、按索引色写回。
5. **旧验收脚本 p169 / p185 / p201 等仍按 `.bio-geo-inline-error` 定位**：
   CAD3D 有平台壳时该元素不再创建，这些旧脚本需要改到 `.bio-dialog-error`；
   本轮要求的回归（p235/p289/p294/p297/p298/p301/p314）不依赖它。

## 5. 真机验收与回归

- `docs/ui-mockups/real/p325-acceptance.mjs`：**97 / 97 PASS**，日志
  `p325-verify-log.txt`。三段：
  1. `struct`：12 个对话框走 `.bio-dialog-shell`（标题/正文/页脚/`role=dialog`/
     Esc/单实例/尺寸档/Button 原语），说明行、长内容滚动容器、无横向滚动；
  2. `cad-only`：2D 命令坞壳 + 提示/chips（P319 回归）；图层改色 → 快照 →
     色块 → 另存 DXF → **服务端按文件回读**（draft-rs 写出/读入）→ 刷新页面
     重开 → 颜色仍在；页面内 harness 验证壳的尺寸档/滚动/错误条/**焦点归还**；
  3. `arch-scheme`：CAD3D 剖切对话框走平台壳，非法输入显示平台错误条
     （`role=alert` + `aria-invalid` + 不关窗 + 零写入），不再出现
     `.bio-geo-inline-error`；改对后提交关窗；单实例 + Esc。
- 回归（本分支真机复跑，日志在各 `p*-verify-log.txt`）：

| 脚本 | 结果 |
|---|---|---|
| p235 | 73 / 73 PASS |
| p289 | 105 / 105 PASS |
| p294 | 62 / 62 PASS |
| p297 | **69 / 70**（1 项为 **main 既有**，见下） |
| p298 | 84 / 84 PASS |
| p301 | 65 / 65 PASS |
| p314 | 149 / 149 PASS（工具数断言 62 → 63，新增 `cad.set_layer_color`） |

**p297 的唯一失败是 main 既有**：脚本断言「导入网格命令在功能区可见可点」，
而 **P312 按用户要求把「导入网格 / 导出网格」从 Ribbon 移除**（命令保留给命令行/
AI，`ribbon-layout.js` 里 `hidden: true`）。在 main（`1627aa00`）上复跑同一脚本
得到完全一致的结果（69/70，同一断言），与本分支改动无关；本轮**没有**改旧验收
脚本。其余 69 项（四边重网格、布尔、修剪、导出、AI 工具等）全部通过。

> p294 首次运行因同机并行任务（另一个 worktree 的 p326 验收）导致演示服务
> 180s 内未就绪而失败；单独复跑 62/62 通过。

## 6. C 的下一步（建议；P328 已实现 1–4）

1. 先给 `bio-ui CommandDock` 增加**富补全**契约：`completion` 返回
   `{ value, label, aliases?, description?, data? }`，渲染时写
   `data-command-id` / `data-alias` 并保留 `role=option` 键盘循环；
2. 给 `CommandDock` 增加 `sidePanel` 插槽与可调宽度（或让 3D 保留自己的侧栏，
   只把历史/prompt/输入/补全换成壳）；
3. 3D 的 `createCommandDockTab` 增加 `mountShell` 分支（与 2D 同构：
   `typeof api.ui.CommandDock === 'function'` 才走），旧宿主保持现实现；
4. 回归 P235/P289/P297/P298/P301 后再切换默认路径。

## 7. 测试

| 包 | 结果 |
|---|---|
| bio-ui | 402 / 402 |
| bio-draft | 18 / 18（另：带 `DRAFT_MODULE` 时真实 draft-io 集成 7 / 7） |
| bio-plugin-cad src | 33 / 33 |
| bio-plugin-cad client/test | 285 / 285 |
| bio-plugin-struct-workbench client | 1130 / 1130 |
| bio-plugin-cad3d client | 1152 / 1152 |
| bio-plugin-steel-design client | 8 / 8 |
| demo-web（ai-tools 手册） | 7 / 7 |
| draft-rs（原生） | 39 / 39 |
