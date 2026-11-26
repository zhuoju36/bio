# P2b 真机验收：模型树 + 对话框壳/按钮 + 求解日志

日期：2026-11-26 · 分支 `feat-design-p2b` · 基线 `main@c8c6cd0`

## 范围

| 文件 | 改动 |
|---|---|
| `packages/bio-ui/src/dialog.ts` | 标题栏 ✕ → 原语 `IconButton`；header/footer/backdrop/阴影 token；footer 原生按钮统一 26px/6px/`--bio-accent`（`!important` 覆盖业务对话框的 P2 前内联指标，不改表单代码） |
| `client/solve-dialog.js` | 动作按钮/状态 chip/日志/摘要/进度全部 token 类；有 `api.ui` 时用 `Button`/`StatusChip`，旧宿主退回 token 类原生元素；P93 阻塞语义不变 |
| `client/model-tree.js` | 行/组头/空态/筛选条/行内删除按钮 token 类；`data-depth` + `--bio-tree-tone`；虚拟列表/懒加载/选择逻辑不动 |
| `client/test/*`、`bio-ui/src/dialog.test.ts` | 单测 +9 条契约/非回归断言；10 万构件基准 |

不改：case/definitions/load/generate 的表单字段与正文按钮（P2c）、虚拟列表实现、
模型树数据/选择/展开/右键逻辑。

## 环境

- 端口 5149；`BIO_DATA_DIR=/tmp/p106-data`、`BIO_WORKSPACE_DIR=/tmp/p106-workspace`、
  `FEMRS_MODULE=/tmp/p106-femrs/femrs.js`（脚本每次起服务前清空）。
- **femrs 产物目标变化（外部）**：并行任务把 `fem-wasm/pkg` 重建成 web 目标
  （ESM + default init），而 `createNodeLoader` 仍按 nodejs CJS 产物加载，直接使用
  会报"缺少 FemModel"。本次用 `/tmp/p106-femrs/femrs.js` 垫片（`initSync` 同步
  实例化 wasm、导出同形命名导出）跑真实求解；仓库代码与 femrs 产物未改。
- 基线性能：detached worktree `/tmp/bio-before-p106` @ `c8c6cd0` + 端口 5148。
- 复跑：`node docs/ui-mockups/real/p106-acceptance.mjs`（自起服务、自清理）。

## 截图（1600×1000 @2x）

| 文件 | 内容 |
|---|---|
| `p106-01-model-tree.png` | 门式刚架：13 组头、组头/子项 token 样式、选中构件 `is-selected` |
| `p106-02-solve-dialog.png` | 求解完成：状态 chip、日志、复制/查看结果/关闭（原语按钮） |
| `p106-02b-solve-solving.png` | 求解中：请求未返回，关闭禁用、进度条、Esc 关不掉 |
| `p106-02c-solve-failed.png` | 坏文档求解 422：红色 chip、完整错误原文、查看问题 |
| `p106-03-dialog-footer.png` | 定义截面对话框：原语 ✕、footer 26px 按钮、确定实心主按钮 |
| `p106-04-100k-tree.png` | 50×50×13 = 100113 构件 / 36414 节点；组头真实计数、DOM 行 O(视口) |
| `p106-05-empty-tree.png` | 无构件文档空态：token 类标题 + 空组说明行 |

## 验收结果：53 / 53 通过，控制台 0 error

关键项（完整日志 `p106-verify-log.txt`）：

- **模型树**：13 个组头（含时程函数/质量源）、组头/行类名正确；行内不写
  font-size/color/padding（虚拟列表只写几何）；点构件 `is-selected` + 属性面板
  「构件 #1」；节点组默认折叠、点组头展开/再折叠；右键不崩；锁定后仍可浏览/选中；
  空态标题/说明走 token 类。
- **普通对话框 footer**：定义/工况/荷载三个窗口 footer 按钮全部 26px、6px 圆角；
  确定按钮 `rgb(76,194,255)` 实心主按钮；标题栏 ✕ 是 `bio-ui-btn--icon bio-ui-btn--sm`
  26×26，标题栏仍 28px。
- **求解日志**：遮罩/`aria-modal`；求解中 chip「求解中…」、进度条可见、关闭禁用、
  Esc 关不掉；完成后 chip「求解完成」、进度收起、查看结果出现、日志 11 行；
  关闭后点「求解状态」胶囊重开，日志条数 11 → 11（重放不重复 append）。
- **失败**：把构件 1 的 `sectionId` 改成 99999 后宽松打开（`analysisBlocked=true`），
  求解 422；模态 chip「求解失败」，摘要保留
  `section-missing: 构件 1 引用了不存在的截面 99999…` 完整原文，关闭可用、查看问题出现。
- **100k**：生成 100113 构件并打开；构件组头显示 100113（懒加载不截断组头计数）；
  DOM 行 45（滚动后 56）；滚动 120 帧 median 16.70ms / p95 18.10ms / max 20.20ms；
  选择切换 5 次中位 279.6ms。
- 控制台 0 error（过滤 WebGL/GPU stall/favicon）。

## 性能：迁移前 / 后（100k 构件）

| 指标 | 基线 `c8c6cd0`（5148） | P2b（5149） |
|---|---|---|
| DOM 行数 | 56 | 56 |
| 滚动 median / p95 / max | 16.70 / 17.60 / 22.30 ms | 16.70 / 18.00 / 22.80 ms |
| 选择 5 次（ms） | 971.8 / 315.6 / 267.2 / 279.8 / 275.4 | 958.1 / 308.4 / 254.4 / 271.4 / 327.2 |
| 选择中位 | 279.8 ms | 308.4 ms |

两条分支的滚动帧与选择中位同量级；首轮 ~1s 是冷启动（100k 整树重算 + 属性面板 +
视口选择事件），非 P2b 引入。Node 侧（DOM 替身）挂载 40.4ms、滚动 0.01ms/帧、
50 次选择 33.64ms/次。详见 [`docs/design-system-p2b.md`](../../design-system-p2b.md)。

## 说明 / 遗留

- 求解中截图对 `/api/solve/stream` **注入 1s 客户端延迟**，只为让 solving 态稳定入镜；
  完成/失败/重开均为真实服务端链路，日志注明。
- 业务对话框正文按钮（新建/复制/删除等）仍保留 P2 前内联样式（22px），P2c 处理。
- 模型树没有右键菜单与锁定提示可迁：右键不绑定事件、锁 UI 在功能区/状态栏/属性面板；
  真机只验证行为不受影响。
- 100k 文档由 `/api/struct/generate` 生成（服务端 ~1.3s，打开 ~4s），不在日常交互路径。
- femrs 产物目标变化导致的 loader 不兼容属外部问题（默认 `pnpm test` 的真机
  femrs 用例会因此失败）；本报告全量测试用同一垫片环境跑，修复归属见设计文档 §7。
