# P92 struct 去 CAD + 工况树默认全折叠

分支 `feat-struct-no-cad`，基线 `main@862401c`，验收端口 **5150（struct）/
5149（cad-only）**。真机脚本 `p92-acceptance.mjs` 自起两个隔离服务
（`/tmp/p92-*`、`/tmp/p92-cad-*`），struct → cad-only 全流程 **52 / 52** 通过；
日志见 `p92-verify-log.txt`。

提交（本分支）：

- `390383c` feat(工况树)：默认全部折叠，点箭头才展开依赖；同文档保留、换文档重置
- `e23ad58` feat(profile)：struct 不再装配 CAD 插件，图纸能力显式降级
- 后续：测试/真机/文档提交（含 `p92-acceptance.mjs`、截图、本报告、app.js 首屏
  open 复用修复）

## 1. 工况树默认全折叠

### 1.1 基线实际结构（先纠正任务描述里的一处假设）

基线 `case-tree.js` 是**扁平节点列表**：每个工况/组合是一行（名称 + 类型 +
状态徽标），它的**依赖行**（续算 / 组合引用 / 模态 / 参考 / 承接）直接铺在该行
下面。没有分组层级、没有虚拟列表、也没有"默认展开集合"——任务描述中的
"结构/工况/组合树 + 虚拟列表 + 展开状态集合"在 `main@862401c` 上并不存在
（虚拟列表在左栏模型树 `model-tree.js`）。因此本次按**节点级折叠**实现：
每个工况/组合都是可折叠节点，叶子是它的依赖行。

### 1.2 规则

| 场景 | 行为 |
|---|---|
| 初态 | 所有节点 collapsed；依赖行**不渲染**（不是 `display:none`） |
| 用户点箭头 | 只展开/折叠该节点；不打开编辑对话框（箭头 `stopPropagation`） |
| 点节点行 | 仍打开对应工况/组合对话框（既有行为不变） |
| 选中（`store.selectCase`） | 不自动展开 |
| 求解 / 结果变化 / 快照刷新 | 不自动展开 |
| 同一文档内刷新（guid 不变） | 保留用户展开状态 |
| 换工作区（guid 变） | 全部回到 collapsed |
| 用户重新打开 / 导入文档（`bio:document-opened`） | 即使 guid 相同也全部回到 collapsed |
| 无依赖的节点 | 不画箭头（叶子占位同宽，缩进不跳） |

状态放在面板自己的 `ui`（`createUi`）里，不进 store、不广播给别的面板；文档
身份用 `document.guid`，与模型树的换工作区重置规则一致；没有 guid 的畸形
文档退回对象身份——宁可多重置一次，也不猜"还是同一份"。此外监听文件命令的
`bio:document-opened`（打开/导入成功）：同一份项目文件再开一次 guid 不变，
单靠 guid 无法识别"这次是重开"，用第二个信号补上。面板卸载时解绑监听。

### 1.3 测试

`packages/bio-plugin-struct-workbench/client/test/case-tree.test.js` 14 条，新增
5 条决策测试：

1. 初态全折叠、节点本身仍可见、箭头朝右；
2. 点箭头只展开该节点且**不打开对话框**，再点收起；
3. 选中工况不自动展开；
4. 同一 guid 快照刷新保留展开；guid 变（换文档）回到全折叠；
5. `bio:document-opened`（同 guid 重开/导入）也回到全折叠，卸载时解绑监听。

## 2. struct profile 不再装 CAD

### 2.1 装配清单

`STRUCT_PROFILE.layers = [AI_LAYER, STRUCT_LAYER]`（`CAD_BASELINE` 已移除）。
`/api/profile` 实测：

| 项 | 值 |
|---|---|
| `plugins` | `bio-plugin-ai, bio-plugin-struct-workbench, bio-plugin-struct-solver-femrs, bio-plugin-struct-multistory, bio-plugin-struct, bio-plugin-struct-tools, bio-plugin-files` |
| `clientModules` | `bio-plugin-ai, bio-plugin-struct-workbench, bio-plugin-struct, bio-plugin-files`（无 `bio-plugin-cad`） |
| `capabilities` | `{ cad: false, struct: true, structAnalysis: true, ai: true }` |
| `degraded` / `failed` / `disabled` | 全部空 |
| 启动日志 | 无 `bio-plugin-cad`、无"缺 CAD"降级噪声 |

`cad-only` 不变：`layers = [CAD_BASELINE, AI_LAYER]`，`plugins = bio-plugin-cad,
bio-plugin-ai`，`capabilities.cad = true`，`/api/drafts.available = true`。

### 2.2 软依赖 `recommends` 的处理

`bio-plugin-ai` 与 `bio-plugin-struct` 的清单原先都有
`recommends: ['bio-plugin-cad']`。`recommends` 缺失**不阻止装配**，但会在
`/api/profile.degraded` 里留下"缺 bio-plugin-cad"，而 struct 是**故意**不装
CAD——留着它等于每次启动都报一条假降级。因此两处 `recommends` 都删掉，注释
写明理由；cad-only 里 CAD 本来就装，行为与原因不变。AI 面板仍按客户端注册表/
服务端工具表合并，CAD 缺席时自然只剩服务端结构工具（客户端 0 · 服务端 16）。

### 2.3 图纸能力（`/api/draft/*`）降级

| 端点 | struct 实测 | 说明 |
|---|---|---|
| `GET /api/drafts` | `200 { available: false, drafts: [...] }` | 夹具列表仍可列举（只是不可打开），供 UI 显示"当前不可用" |
| `GET /api/draft` | `503` | "当前 profile（struct）没有装配 CAD 插件，无法读取图纸" + 切换指引 |
| `POST /api/draft/extract` | `503` | "没有装配 CAD/图纸插件（bio-plugin-cad），无法从图纸提取构件。手工建模与求解不受影响" + 切换指引 |
| `/api/draft/save`、`/scene*`、`/break*`、`/trim`、`/extend` | `503` | 复用同一能力守卫，不会 500 |

**图纸提取的依赖结论**：`bio-struct-from-draft` 本身是纯函数包（只消费
`DraftDocument`），不依赖 CAD 插件；但 demo 的提取端点必须先打开图纸，而打开
图纸的唯一运行时入口是 `ctx.cad.open()`（需要 `bio-plugin-cad` + `draft-io`）。
所以 struct 下"从图纸提取"**如实不可用**，不是伪造能力。手工建模、求解、
工况树、结果、AI 16 个工具全部不受影响；门式刚架实测可打开/求解/模型检查。

### 2.4 客户端

- 无 CAD 客户端模块时，`app.js` 不报错：没有 `draft-viewport` / `draft-layers`
  面板，`window.__draftTools` 为 `undefined` 是**预期**；
- AI 面板：客户端 0 · 服务端 16，工具全部 `struct.*`；
- 功能区：8 个结构页签（文件/建模/定义/荷载/分析/结果/视图/工具），无 CAD
  「开始」页签；`.bio-shell-ribbon = 1`、面板内旧 `.bio-ribbon = 0`；
- `/api/struct/state`、`/api/tools` 等结构链路正常。

## 3. 真机验收（52 / 52）

`p92-acceptance.mjs` 覆盖：

1. struct profile：插件/客户端模块/能力/降级；`/api/draft`、`/api/draft/extract`
   503 文案；`/api/tools` = 16 个 `struct.*`；
2. struct 浏览器：8 个页签、无 CAD 页签/面板、`__draftTools` 不存在；
   工况树初态全折叠、点箭头展开 2 条依赖、切到方板再回门式刚架恢复全折叠；
   功能区求解 + 模型检查（0 error / 0 warning / 0 info）；
   AI 面板 16 个结构工具；
3. cad-only：`bio-plugin-cad` 仍装配、15 个 CAD 工具、1 个功能区、
   页签 开始/文件/工具、`/api/drafts.available=true`；
4. 控制台：除 cad-only 下 AI 面板回退 `/api/struct/state` 的既有 503 外 0 error。

截图：

- `p92-01-case-tree-collapsed.png`：门式刚架工况树初态（3 节点，组合箭头朝右，
  无依赖行）；
- `p92-01b-case-tree-expanded.png`：点箭头后的对照（2 条引用行）；
- `p92-02-struct-no-cad.png`：struct 整页——8 个结构页签、无 CAD 页签/面板、
  求解完成、模型检查 0 问题、工况树全折叠；
- `p92-03-ai-tools.png`：AI 面板「客户端 0 · 服务端 16」，工具全部 `struct.*`；
- `p92-04-cad-only-ok.png`：cad-only 整页——开始/文件/工具、15 个 CAD 工具。

## 4. 测试与构建

| 命令/范围 | 结果 |
|---|---|
| `pnpm test` | `src 2773 / pass 2750 / fail 0`，`test 277`，`workbench 774`（基线 770，+4），`demo 562`（基线 560，+2） |
| `bio-struct-analysis` 单包 | 825 / 825 |
| `bio-struct-model` 单包 | 501 / 501 |
| `bio-plugin-norm-cn` 单包 | 156 / 156 |
| `pnpm typecheck` | 通过 |
| `pnpm build` | 通过 |
| i18n 覆盖率 | `63.7%`（阈值 ≥ 63.7%） |

## 5. 附带修复（真机验收发现，非本任务核心）

`app.js` 的 `initialOpen` 是"首屏宿主 open"的 promise，原先**永不释放**：用户
从别的专业/工作区切回**首屏工作区**时，`onWorkspaceChange` 会拿到一个早已
resolve 的 promise，宿主不再真正 open，文档停在上一个工作区，界面看起来
"切不回去"。本次在首屏 open 完成后把它置空（复用只保留给首屏并发的那一次），
并在真机脚本里用默认首屏工作区做"切走→切回"验证。该修复与工况树/装配无耦合，
但不修会让"切到另一工作区再回来"的人工验收得到假失败。

## 6. 遗留与后续

- **未来 struct 需要图纸提取**：三条路，按代价从低到高：
  1. 显式切到 `cad-only` 或新增一个 `struct+cad` profile（最省事，仍能保持
     struct 默认干净；`/api/draft/extract` 已经按能力判定，切过去即可用）；
  2. 给 struct 增加一个**无 UI 的图纸服务**（`bio-plugin-cad` 的 headless
     半边：`ctx.cad.open()` + `draft-io`），不注册视口/图层/15 个客户端工具，
     只把 `cad` 能力供给提取端点——需要新插件/新能力，本次未做；
  3. 运行期按需装载 CAD 插件（改 active profile / loader）：会把 15 个工具、
     视口与 CAD 页签重新带进工作区，噪声最大，不建议作为默认路径。
- 图纸提取在 struct 下的错误文案已经写明"手工建模与求解不受影响"，但没有
  自动提供"切换专业"按钮（切换入口仍在「文件 → 系统 → 切换专业」）；如果需要
  一键跳转，应在平台外壳做命令，而不是让提取端点做 profile 切换。
- `p92-acceptance.mjs` 使用的 `?workspace=` 仅用于定位默认工作区；脚本不依赖
  `?demo=` 等演示参数。
