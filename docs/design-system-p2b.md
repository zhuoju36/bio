# 设计系统 P2b：模型树 + 对话框壳/按钮 + 求解日志对话框迁移

> 分支 `feat-design-p2b`，基线 `main@c8c6cd0`（P2：属性面板 + 底栏已迁移）。
> 范围：**只改 workbench client 的 `model-tree.js`、`solve-dialog.js`，以及
> `bio-ui/src/dialog.ts`**（不含 case/definitions/load/generate 的表单字段，
> 那是 P2c）。不重写模型树虚拟列表/数据逻辑，不改对话框 API/行为。

## 0. 结论

1. **对话框壳/按钮**：标题栏 ✕ 换成 `bio-ui` 原语 `IconButton`（ghost/sm，
   26×26，保留 `bio-dialog-close` 兼容类供求解对话框禁用与自动化定位）；
   `DIALOG_STYLES` 清零 22 个裸色，header/footer/backdrop/阴影全部 token。
   footer 的原生 `<button>` 统一到 `.bio-ui-btn--sm` 同一套
   `--bio-control-sm / --bio-radius-md / --bio-accent` 指标；业务对话框
   （定义/工况/荷载）自己在按钮上写的 P2 前内联样式，由平台在 footer 这一层
   用 `button:not(.bio-ui-btn)` + `!important` 覆盖，**不改它们的表单代码**
   （P2c 再迁）。对话框 API（openDialog/closeDialog、焦点陷阱、z-index、
   尺寸、onBeforeClose、单实例、拖动/夹取/记忆）不变。
2. **求解日志对话框**：header 关闭复用平台的 `IconButton`；对话框内
   「复制 / 查看问题 / 查看结果 / 关闭」改用 `api.ui.Button`（sm；查看结果
   primary），状态标题改 `StatusChip`（ok/warn/error/info，tone 直接来自
   `solveSummary` 纯函数）。12 处 `cssText`、7 处 `style.display`、29 个裸色
   清零，改 `bio-solve-*` 类 + token，经 `api.injectStylesOnce` 注入一次。
   P93 的阻塞语义全部保留：`modal:true`、求解中 `onBeforeClose` 恒 false、
   关闭按钮/标题栏 ✕ 禁用、Esc 与全局快捷键拦截、实时日志自动滚底、
   5 分钟无日志提示、失败保留完整原文、关闭后可重开缓存。无 `api.ui` 的旧宿主
   退回 token 类原生按钮/状态 chip。
3. **模型树**：行工厂不再逐属性写内联样式（原 64 条），盒模型/字号/缩进/
   选中/徽标/行内动作收进 `MODEL_TREE_STYLES`，缩进用 `data-depth`，构件分类色
   经行级 `--bio-tree-tone` 传入（tone 仍是 labels.js 的数据，不新增色表）。
   组头/子标题/说明/「显示更多」/施工阶段筛选条/空态标题改 token 类；行内
   「删除」从可点 span 换成真实 `<button>`（可聚焦，点击语义不变）。
   虚拟列表、懒加载、选择/展开/右键/阶段过滤逻辑**未改**；时程函数/质量源/
   体块/层数等组照常显示。
4. **样式基线**：全仓 **1129 → 978（−151）**；workbench **580 → 451（−129）**，
   bio-ui **57 → 35（−22）**。`model-tree.js` 81、`solve-dialog.js` 48、
   `dialog.ts` 22 全部清零。`check:styles` 新增 **0**。

## 1. 文件与原语

| 文件 | 改动 | 原语/token |
|---|---|---|
| `packages/bio-ui/src/dialog.ts` | 关闭按钮、header/footer/backdrop/阴影 token 化；footer 原生按钮统一 | `IconButton`；`--bio-surface/line/text/overlay/shadow-strong/control-sm/radius-md/accent/focus-ring` |
| `packages/bio-plugin-struct-workbench/client/solve-dialog.js` | 动作按钮/状态 chip/日志/摘要/进度/超时提示全部 token 类；样式注入 | `api.ui.Button`、`api.ui.StatusChip`（无 `api.ui` 退回 token 类原生元素） |
| `packages/bio-plugin-struct-workbench/client/model-tree.js` | 行/组头/空态/筛选条/动作按钮 token 类；样式注入；`applyRowBox` 改 data-depth | `--bio-*` token（树行本身不需要原语：每行 5 个节点的虚拟列表用原语句柄会引入逐行生命周期管理，反而拖慢复用） |
| `packages/bio-plugin-struct-workbench/client/test/*` | 单测更新 + 新增 | — |
| `packages/bio-ui/src/dialog.test.ts` | 原语关闭按钮/守卫/token 断言 | — |
| `scripts/design-token-baseline.json` | 收紧到 978 | — |

### 1.1 对话框 API 的兼容性

- `DialogHandle` 的三个字段（`root/body/footer`）、`setTitleSuffix`、`close`
  不变；`openDialog` / `closeDialog` / `closeAllDialogs` / `configureDialogs`
  不变。
- 关闭按钮根节点仍是 `<button>`，`disabled` / `title` / `aria-disabled` 仍可
  由使用方直接改（求解对话框靠它禁用标题栏 ✕）；`bio-dialog-close` 类保留。
- footer 仍是空的 `<footer class="bio-dialog-footer">`，业务代码照旧 append
  自己的按钮；平台只负责外观，不接管它们的点击语义。
- 原语关闭按钮的句柄随 `closeRecord` 销毁（解绑 click、移除 DOM、释放原语
  样式引用计数），不引入泄漏。

## 2. 求解日志：两套按钮路径

| 宿主 | 按钮 | 状态 chip | 样式 |
|---|---|---|---|
| 有 `api.ui`（当前 demo/宿主） | `Button`（sm，primary 只给查看结果） | `StatusChip` | 原语样式 + `bio-solve-*` 布局类 |
| 旧宿主（无 `api.ui`） | 原生 `<button class="bio-solve-button">` | 原生 `<span class="bio-solve-chip">` | 同一组 token 类 |

两条路径的**行为**一致：`setDisabled` 走句柄 `update`（旧路径走原生属性），
`setHidden` 同时改元素 `hidden`；CSS 用
`.bio-solve-actions .bio-ui-btn[hidden] { display:none }` 抵消原语的
`display:inline-flex`。禁止关闭时 `onBeforeClose` / 关闭按钮 / 标题栏 ✕ 三处
同时兜底。

## 3. CSS 清理与基线

| 范围 | P2b 前 | P2b 后 | 变化 |
|---|---|---|---|
| 全仓 | 1129（color 638 / inline 475 / selector 14 / styleTag 2） | **978**（570 / 392 / 14 / 2） | **−151** |
| `bio-plugin-struct-workbench` | 580 | **451** | −129 |
| `bio-ui` | 57 | **35** | −22 |
| `model-tree.js` | 81（17 color + 64 inline） | **0** | −81 |
| `solve-dialog.js` | 48（29 color + 19 inline） | **0** | −48 |
| `dialog.ts` | 22 color | **0** | −22 |

新增违规 **0**；`check:styles` 的 `--self-test` 通过。未新增 CSS 文件、未加依赖；
两个 workbench 文件都用已有的 `api.injectStylesOnce` 注入。

**为什么删除的 `.bio-tree-*` CSS 是 0 条**：P2b 前仓库里**没有**任何
`.bio-tree-*` 样式规则（grep 只命中 model-tree.js 自己写的类名与测试），旧树
完全靠行内样式；本任务新增的 `MODEL_TREE_STYLES` 是**第一份**树样式，不存在
"重复 CSS 可删"。类名沿用，既有自动化选择器不需要改。

## 4. 测试

| 测试 | 结果 |
|---|---|
| `node --test packages/bio-ui/src/dialog.test.ts` | **22 / 22**（20 + 2：原语 ✕ + 守卫、token/footer 指标） |
| `node --test .../client/test/solve-dialog.test.js` | **19 / 19**（17 + 2：原语路径、样式 token/注入一次） |
| `node --test .../client/test/model-tree.test.js` | **45 / 45**（40 + 5：空态类、筛选条、组头结构/行无内联、按钮、10 万基准） |
| workbench client 全量 | **857 / 857** |
| 全仓 `pnpm test`（`FEMRS_MODULE=/tmp/p106-femrs/femrs.js`，见 §7） | src **2909**（pass 2886 / skip 23）、test **289**、workbench **857**、demo **642**，fail 0 |
| `pnpm run typecheck` | 通过（25 个 tsconfig + 检查脚本） |
| i18n 覆盖率 | **66.5%**（未新增词条；README 文案用中文注释） |

新增测试钉住决策点：
- 原语关闭按钮仍是同一条关闭路径（守卫 `onBeforeClose` 生效）；
- 求解中禁用/显隐必须走原语 `update`，关闭窗口销毁句柄；
- 样式字符串无裸色、footer 控件高统一；
- 模型树行工厂不写内联字号/颜色/padding（防回退）；
- 行内删除是真实 `<button>`；
- 10 万构件基准（DOM 行数、挂载/滚动/选择时间）作为非回归闸门。

## 5. 性能（100k 构件）

同一台机器、同一份 50×50×13 = 100113 构件文档；基线 = detached worktree
`/tmp/bio-before-p106` @ `c8c6cd0`（端口 5148），迁移后 = 当前分支（端口 5149）。
滚动为 120 帧、每帧 `scrollTop += 240`；选择为 5 次 click → 两帧，取中位。

| 指标 | 基线 `c8c6cd0` | P2b | 判定 |
|---|---|---|---|
| DOM 行数（视口 1000px） | 56 | 56 | 不变 |
| 滚动帧中位 | 16.70 ms | 16.70 ms | 不变 |
| 滚动帧 p95 | 17.60 ms | 18.00 ms | 同量级（噪声） |
| 滚动帧 max | 22.30 ms | 22.80 ms | 同量级（噪声） |
| 选择切换（5 次） | 971.8 / 315.6 / 267.2 / 279.8 / 275.4 ms | 958.1 / 308.4 / 254.4 / 271.4 / 327.2 ms | 中位 279.8 → **308.4 ms**（同量级，首轮冷启动占主导） |
| 选择中位 | 279.8 ms | 308.4 ms | 同量级（±10%） |
| Node 侧 100k 挂载 / 滚动 | — | 40.4 ms / 0.01 ms 每帧（DOM 替身） | 通过 |

选择切换的 ~1s 首轮是冷启动（属性面板 + 视口选择事件 + 整树 100k 重算），
第 2 次起 ~250–330 ms；两条分支同量级，说明 P2b 没有把成本搬进渲染。

## 6. 真机验收

脚本 [`ui-mockups/real/p106-acceptance.mjs`](ui-mockups/real/p106-acceptance.mjs)，
日志 [`p106-verify-log.txt`](ui-mockups/real/p106-verify-log.txt)：
**53 / 53 通过**，控制台 **0 error**。覆盖：13 组树、展开/折叠、选中、锁定后
浏览、空态、三个普通对话框 footer（定义/工况/荷载同为 26px）、求解中/完成/
重开/失败（坏文档 422 原文）、100k 构件树与滚动/选择性能。截图见
`p106-01…` 系列（`p106-01-model-tree.png` 为本次门式刚架树，`p106-02` 完成态，
`p106-02b` 求解中，`p106-02c` 失败，`p106-03` 对话框 footer，`p106-04` 100k，
`p106-05` 空态）。

## 7. 遗留 / 边界

- **case/definitions/load/generate 的表单字段与正文按钮未迁**（P2c）；本任务只
  统一了 footer 这一层，业务按钮仍保留各自 P2 前的内联样式与尺寸（正文里的
  「新建/复制/删除」仍 22px）。
- **模型树没有锁定提示可迁**：锁定状态在功能区/状态栏与属性面板里表达，树本身
  不是编辑入口；真机只验证"锁定后树仍可浏览/选中"。没有新增锁 UI（不在范围）。
- 模型树没有右键菜单：右键事件不绑定（视口的右键菜单仍在画布）；真机只验证
  "右键不崩、不影响选中"。
- 求解模态的"求解中"截图对 `/api/solve/stream` 注入了 1s 客户端延迟（仅为了让
  solving 态稳定出现在截图里）；完成/失败/重开都是真实服务端链路。延迟在日志中
  如实记录。
- 100k 场景是用 `/api/struct/generate` 生成的 50×50×13 文档；生成/打开需要
  ~1.3s / ~4s（服务端），不在日常交互路径上。
- 本任务没有改 `model-tree.js` 的虚拟列表/数据逻辑，也没有改 `api.ui` 契约；
  旧宿主仍走原 vnode/DOM 路径。
- **验收环境的外部变化**：2026-11-26 22:07 并行任务把
  `femrs/crates/fem-wasm/pkg` 重建成 wasm-bindgen **web 目标**（ESM + default
  init），而 `bio-struct-solver-femrs` 的 `createNodeLoader` 仍按
  `wasm-pack --target nodejs` 的 CJS 产物加载（`loaded.default ?? loaded` 后
  检查 `FemModel`），于是 default 变成 init 函数、求解报
  "该模块不是 femrs 的 WASM 产物（缺少 FemModel）"。本任务**没有改** femrs 或
  loader；真机验收用 `/tmp/p106-femrs/femrs.js` 垫片（`initSync` 同步实例化
  wasm 后导出同形命名导出）跑通真实求解。修复归属在 femrs 产物目标或
  `createNodeLoader`（需要 `await module.default()` 或改回 nodejs 产物）。
  **因此默认 `pnpm test` 会在这批真机 femrs 测试上失败（与本分支改动无关）**；
  本报告的全量测试是带 `FEMRS_MODULE=/tmp/p106-femrs/femrs.js` 跑的。
