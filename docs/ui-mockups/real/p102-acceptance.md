# P102 项目级 AI 工具：保存 / 打开 / 导出 + 网关不可逆确认

## 结论

- 新增 4 个**服务端** AI 工具：`struct.save`、`struct.open`、`struct.export_results`、
  `struct.export_model`，全部 `impact: 'irreversible'`。AI 的「建模 → 荷载 → 求解 →
  验算 → 保存/打开」闭环现在走真实磁盘项目，不再止步于内存文档。
- 网关从"irreversible 一律 403"改成"**必须请求体顶层 `confirmed:true`**"；缺失统一
  403 `tool-confirmation-required`。请求体 `arguments` 里的 `confirmed` **不算**确认。
- 不可逆操作在面板里有**两道用户动作**：应用提案 → 「确认执行」二次确认。确认探测的
  403 被工具桥映射成 `requiresConfirmation`，复用既有 `onConfirm` 流程；确认文案已改为
  用户能读懂的一句（不再把 `confirmed:true` 字段名甩给用户）。
- 实现**不通过 HTTP 回环**到自身：工具在宿主进程内调用端点背后的同一批函数
  （`saveWorkspaceDocument` / `resolveCurrentDocument` + `openRequest` +
  `recordOpen` / `buildStructSnapshot` + `resultsCsv` / `modelCsv`），序列化、版本门、
  派生、CSV 格式化都只有一份。
- 真机 **56 / 56 PASS**（5148 演示服务 + 本地假模型；本机 5149 被另一个 worktree 的
  服务占用，脚本用 `BIO_P102_MODEL_PORT=5147` 跑），控制台 0 error（预期内的 403
  确认探测与既有 503 除外），磁盘 `project.json` / 结果 CSV / 越界拒绝均有真实证据。

## 工具契约

| 工具 | 参数 | 副作用 / 前置 | 成功返回 |
|---|---|---|---|
| `struct.save` | 无 | 把当前文档写回**当前磁盘项目**的 `project.json`（同目录临时文件 + rename）。要求当前工作区是磁盘项目（`root:rel`）；求解进行中拒绝 | `workspace`、`path`（相对根，如 `proj-a/project.json`）、`savedAt`（ISO 8601）、`bytes`、`sha256`（**回读磁盘内容**算出）、`members`、`note` |
| `struct.open` | `workspace`（必填）、`discard`（可选） | 读磁盘 / 夹具最新版本 → 版本门 → `editable` 打开 → 登记归属；**清空撤销/重做历史与旧求解结果**。当前有未保存修改时必须 `discard:true`；求解进行中拒绝 | `workspace`（规范化 id）、`name`（工作区显示名 = 目录名）、`members`、`mode`、`editable`、`analysisBlocked`、`issueCount`、`clearedHistory`、`note` |
| `struct.export_results` | `path`（可选）、`case`（可选） | 把当前**未过期**结果导出成 CSV（BOM + CRLF + 12 位有效数字；位移 / 端力 / 反力 / 平衡四表）。要求当前磁盘项目 + 有结果；无结果 / 过期 / 多工况未指定 `case` → 可操作错误 | `workspace`、`path`（相对项目目录）、`case`、`bytes`、`exportedAt`、`overwritten`、`note` |
| `struct.export_model` | `path`（可选） | 把当前模型导出成 CSV（位置 / 构件 / 荷载三表）。要求当前磁盘项目 + 文档 | `workspace`、`path`、`members`、`bytes`、`exportedAt`、`overwritten`、`note` |

**确认规则（服务端权威，不能只靠客户端）**

1. 网关：四个工具都是 `irreversible`，请求体顶层没有 `confirmed:true` →
   `403 tool-confirmation-required`，工具**一次都不执行**。
2. `struct.open` 的第二道闸门：当前文档与磁盘 `project.json` 的规范化序列化不一致
   （或当前不是磁盘项目但有内存编辑）时，工具在**服务端**检查 `arguments.discard === true`；
   缺失就拒绝并说明"请先 `struct.save`，或确认丢弃后带 `discard:true` 重新调用"。
   这一层与客户端弹窗无关——即使有人绕开面板直接调网关，也拿不到"静默丢弃"。
3. 求解进行中（`analysis.solving === true`）时 `struct.save` / `struct.open` 拒绝，
   文案与 HTTP 写路由的 409 同源（`solve-in-progress.ts`）。

## 磁盘安全边界（导出）

- 路径一律相对**当前项目目录**；`normalizeProjectRelativePath` 在词法层拒绝绝对路径、
  `..`、反斜杠、空字节、隐藏目录与 `node_modules`；
- 真实层对项目目录与父目录都 `realpath`，并比较"是否仍在项目目录内"——
  字符串前缀挡不住符号链接；
- 目标已存在时必须是普通文件（不是目录、不是符号链接，绝不透过链接写盘）；
- 不允许覆盖项目自己的 `project.json`；
- 写入走"同目录隐藏临时文件 + rename"，失败清理临时文件，目标文件保持原样；
- 父目录必须已存在（不替用户递归建目录）。

## 实现位置

- `examples/bio-demo-web/src/struct-tools-project.ts` —— 4 个工具的实现与组装
  （`structProjectTools` / `STRUCT_PROJECT_TOOL_NAMES`）。
- `examples/bio-demo-web/server.ts` —— 宿主登记（与编辑类工具并列；`currentStructAnalysis`
  统一"调用时现取服务"）、shutdown 注销。
- `examples/bio-demo-web/src/tool-gateway.ts` —— irreversible 确认闸门。
- `packages/bio-plugin-ai/client/tools.js` —— 403 `tool-confirmation-required` →
  `requiresConfirmation`（二次确认的触发信号）。
- `packages/bio-plugin-ai/client/proposal.js` / `panel.js` / `messages.js` ——
  不可逆提案的影响说明与确认文案。
- 单测：`examples/bio-demo-web/src/struct-tools-project.test.ts`（16 例）、
  `tool-gateway.test.ts`（+2 例）、`packages/bio-plugin-ai/client/test/tools.test.js`（+2 例）。

## 真机验收

```bash
# 仓库根目录；5149 被占用时用 BIO_P102_MODEL_PORT 换一个（本次用 5147）
BIO_P102_MODEL_PORT=5147 node docs/ui-mockups/real/p102-acceptance.mjs
```

- 演示服务 5148（`BIO_PROFILE=struct`，数据 `/tmp/p102-data`，工作区
  `/tmp/p102-workspace`，`FEMRS_MODULE` 指本机 wasm 产物）；本地假模型 5149 / 5147。
  脚本自起服务、用 Playwright 在真实浏览器里驱动 AI 面板。
- **保存**：`struct.open(default:proj-a)` → `struct.update_member`（改 B1 名称）→
  `struct.save`；磁盘 `proj-a/project.json` 真的出现 `B1-AI保存`，工具行显示
  `proj-a/project.json`，保存前后文件内容不同（p102-01）。
- **二次确认**：`struct.save` 应用后弹出「确认执行 / 取消」行，说明"会写盘 / 覆盖文件，
  不可撤销"（p102-04 是确认弹窗本身）。
- **打开**：未保存时 `struct.open(default:proj-b)` 被拒（工具行原文给出 `discard:true`）；
  带 `discard:true` 后文档切成「悬臂梁」，`/api/struct/state` 与模型树同时变化，
  构件数 4 → 1（p102-02）。
- **导出**：求解当前文档后 `struct.export_results` 写出
  `proj-b/results-<时间戳>.csv`（533 字节，含位移 / 反力 / 平衡表）；
  `path: '../escape.csv'` 被拒，项目外与项目内都没有 `escape.csv`（p102-03）。
- **网关**：`POST /api/tools/call {name:'struct.save'}` → 403
  `tool-confirmation-required`；`arguments:{confirmed:true}` 仍 403。
- **profile**：struct 下 `/api/tools` 20 个服务端工具（基线 16 + 4）；cad-only 下 0 个
  `struct.*`，经网关调 `struct.save` → 403 `tool-not-in-profile`。
- 控制台 0 error（预期内 403 确认探测 6 次 + 既有 503 除外），日志见
  [`p102-verify-log.txt`](p102-verify-log.txt)。

## 测试与检查

| 项 | 结果 |
|---|---|
| `node --test examples/bio-demo-web/src/*.test.ts` | **600 / 600**（基线 582：+16 项目工具 +2 网关） |
| `node --test packages/*/src/*.test.ts` | **2868**（与基线一致；841 analysis / 520 model / 156 norm-cn） |
| `node --test packages/*/test/*.test.js` | **289 / 289** |
| `node --test packages/bio-plugin-struct-workbench/client/test/*.test.js` | **822 / 822** |
| `pnpm run typecheck` | 通过（含 `check-joint-node-wording` / `check-test-tsconfigs` / `check-design-tokens --self-test` / 21 个 tsconfig.test） |
| `pnpm run check:styles` | 新增违规 **0** |
| `node scripts/i18n-coverage.mjs` | **65.9%**（1992 / 3022，与基线一致；新增确认文案已入 `messages.js`） |
| 真机 `p102-acceptance.mjs` | **56 / 56 PASS** |

## 截图

| 文件 | 内容 |
|---|---|
| `p102-01-save.png` | 保存回合：左树出现 `B1-AI保存`，会话里 `struct.update_member` / `struct.save` 两行成功，保存行显示相对路径与字节数 |
| `p102-02-open.png` | 打开回合：无 `discard` 的 `struct.open` 显示失败原因；带 `discard` 后树/工况/构件数切到 proj-b（悬臂梁） |
| `p102-03-export.png` | 导出回合：`results-<时间戳>.csv` 成功（533 字节）；`../escape.csv` 被拒并给出路径规则 |
| `p102-04-confirm.png` | 不可逆操作的「确认执行 / 取消」二次确认行（文案：会写盘 / 覆盖文件，不可撤销） |

## 遗留（如实记录）

1. **AI 的 `struct.open` 不会更新宿主的"当前工作区"**：服务端文档/会话/树/面板都切到
   新项目（`/api/struct/state` 一致），但 `app.js` 的 `currentWorkspace.id` 仍是首屏工作区，
   于是左上下拉与 3D 视口几何要等用户重新打开一次才跟上（p102-02 截图里树是悬臂梁、
   画布仍是门式刚架，就是这个已知限制）。修法需要宿主在 AI 工具成功后接一个带 workspace
   的窗口事件；`app.js` / 视口 store 不在本任务的文件所有权内。
2. **AI 的 `struct.save` 不会清客户端「● 未保存」标记**：该标记由宿主文件命令的
   `bio:document-saved` 事件清除；AI 工具没有发这条宿主事件（同上，属于宿主外壳）。
   磁盘状态是正确的，只是状态栏标记要等用户手动保存/重开。
3. **真正的并发锁**：工具执行体是同步的（Node 单线程下不会与其它请求交错），跨请求的
   危险窗口（求解中换文档 / 写盘）由 `analysis.solving` 兜住；**没有**跨进程 / 多实例的
   互斥锁。将来异步化工具执行或支持多实例时，需要显式的 operation mutex。
4. 本阶段不做 `struct.new_project`、删除 / 重命名项目；`struct.open` 只按 id 打开
   已存在的磁盘项目或演示夹具。
5. 服务端模型锁（`DocumentSession.locked`）目前仍不是界面锁的自动镜像（P73 遗留），
   本任务未改变这一点；`struct.save` 与 HTTP 保存一样不受锁限制（保存不是改模型）。
