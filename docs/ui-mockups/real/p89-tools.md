# P89 结构编辑类 AI 工具（可逆编辑 + 荷载 + 撤销/重做）

分支 `feat-ai-edit-tools`，基线 `main@5d81a0e`，验收端口 **5155**（假模型 5311）。
真机脚本 `p89-acceptance.mjs` 自起演示服务（隔离数据 `/tmp/p89-data`、
工作区 `/tmp/p89-workspace`）与本地假模型，**57 / 57** 通过；日志见
`p89-verify-log.txt`。

## 1. 解决的问题

P88 把服务端工具接进了 AI 面板，但网关只放行 `impact: 'read'`：AI 能看、能算，
**不能改模型**。结构设计里"看数"只是起点，用户真正要的是"把 B1 换成 400×400、
加一条跨中荷载、再撤回去"。

本任务补齐三组服务端工具，并把**历史记账**抽成宿主级可复用函数，让 AI 工具与
应用内 Ctrl+Z/Ctrl+Y 写同一份 `DocumentSession` 双栈：

```
AI 面板（提案卡 → 用户点「应用」）
  → POST /api/tools/call  { name, arguments, confirmed: true }
  → tool-gateway.resolveToolCall（能力 + 影响面 + confirmed）
  → runTool
      → struct.update_member / …       → membersRequest（与 HTTP 同一套校验）
      → struct.add_load / remove_load  → loadsRequest（与 HTTP 同一套 Load 校验）
      → struct.undo / redo             → undoRequest / redoRequest
  → recordHistoryEdit（快照 → 编辑 → 无变化不记步 → DocumentSession.recordStep）
  → service.edit() 发 struct/document-changed → SSE → 界面刷新
```

## 2. 工具清单

| 工具 | impact | 参数 | 动作 |
|---|---|---|---|
| `struct.get_member` | read | `id` | 单构件完整字段 + 支座/样式荷载/时程荷载引用 + 可用截面/材料 |
| `struct.list_loads` | read | — | 全部荷载样式与每条 `{index, kind, load}`（patternId + loadIndex 寻址） |
| `struct.update_member` | reversible | `id`, `member` 补丁 | 单构件补丁：kind/points/sectionId/materialId/name/beta/offsets/releases/segments/surface |
| `struct.update_members` | reversible | `ids[]`, `member` 补丁 | 同一补丁批量应用；一次调用 = 一步历史 |
| `struct.delete_members` | reversible | `ids[]`, `cascade?` | 批量删除；默认不级联（有引用整批拒绝），`cascade:true` 一并删引用 |
| `struct.add_member` | reversible | `member` 完整定义 | 新建 frame（两端点 + 截面 + 材料；端点按 1e-6 m 对齐并消费孤立节点） |
| `struct.add_load` | reversible | `patternId`, `load` | 六种 `Load` 联合追加到样式末尾，返回 `loadIndex` |
| `struct.remove_load` | reversible | `patternId`, `loadIndex` | 按 pattern + 下标删除（撤销恢复整个 loads 数组） |
| `struct.undo` | reversible | — | 撤销应用内历史的最近一步（与 Ctrl+Z 同一份栈） |
| `struct.redo` | reversible | — | 重做（与 Ctrl+Y / Ctrl+Shift+Z 同一份栈） |

**不支持的字段显式拒绝**：`struct.update_member(s)` 只接受
`kind/points/sectionId/materialId/name/beta/offsets/releases/segments/surface`；
`taper` 等不在其中，工具返回 `不支持的构件字段：… 可用字段：…`，不静默忽略
（HTTP 单条端点维持既有"忽略未知键"行为，只有工具路径收紧，因为模型会
把"没报错"理解成"改成功了"）。

`schema 完整`：参数用 `bio-core` 的 DSL 声明，模型侧 JSON Schema 由
`argsJsonSchema` 投影；输出 schema 显式声明 `changed/ids/fields/canUndo/
recorded/members/resultStale/note`（荷载与 undo/redo 各自带 `patternId/
loadIndex/kind` 或 `direction/label/canUndo/canRedo`）。

## 3. 历史记账：路由与工具共用一份

`examples/bio-demo-web/src/struct-history.ts` 新增：

- `recordHistoryStep(session, previous, label, options)`：**唯一底层入口**，
  HTTP 的 `recordEditRequest` 与工具的 `recordHistoryEdit` 都走它；
- `recordHistoryEdit(session, service, label, mutate, options)`：
  `操作前快照 → mutate() → 无变化判定 → recordStep`；
  - `mutate` 抛错 → 不记步（编辑失败，文档未成功改变）；
  - 领域校验返回 `ok:false` → 工具层抛 `ToolDomainError`，不记步；
  - 编辑成功但文档语义等价 → 不记步；
- `sameDocument`：**规范化序列化**（对象键递归排序、数组保序）比较。
  直接 `JSON.stringify` 会把 `store.updateMember` 的键顺序重排误判成"变了"，
  于是"改成原值"也占一步——这条在单测里钉住。

标签复用 HTTP 的 `describeOperation`（`修改构件 B1（#2）的细分段数`），
批量 / 删除用显式中文标签（`批量修改 3 个构件`、`删除 2 个构件`）。

**边界**：

- 一次工具调用**恰好一步**；批量更新/删除在 `store.transaction` 内执行，
  任一失败**逆序回滚**，不会留下"改了一半、还没记步"的文档；
- `struct.undo` / `struct.redo` 不压新步：只在双栈之间搬（与 `undoRequest` 一致）；
- 结果过期交给既有 `inputHash`：编辑只让旧结果失效，不偷偷重算；
  工具返回 `resultStale` 提醒模型重新 `struct.run`。

## 4. 网关与确认

`tool-gateway.ts`：

| impact | 行为 |
|---|---|
| `read` | 直接执行，`resolved.confirmed = false` |
| `reversible` | 请求体**顶层** `confirmed: true` 才执行；否则 403 `tool-confirmation-required` |
| `irreversible` | 仍 403 `tool-impact-not-allowed` |

- `confirmed` 只认字面量 `true`；写进 `arguments` 不算（单测覆盖）——
  确认是"用户点过提案"的事实，不是模型可填的参数（ADR-0016 §二）；
- `resolved.confirmed` 原样进 `runTool` 的 `ToolExecution.confirmed`，供审计；
- `/api/tools` 列表包含 reversible 工具（16 条 = 8 read + 8 reversible）。

AI 面板侧（`bio-plugin-ai/client/agent.js`）：`reversible` 的确认就是**提案卡被
应用**，因此应用后首次调用直接带 `{ confirmed: true }`；`irreversible` 保持
"先裸调 → 工具返回 requiresConfirmation → 二次确认"的流程不变。

## 5. 服务端锁（诚实声明）

现状：界面锁（workbench `model-lock.js`）是**客户端会话态**，服务端原本不知道。
AI 工具在服务端直接改文档，如果只看客户端锁，锁定态下 AI 仍能改——用户看到的
"已锁定"就是假的。

本次落地的是**显式服务端锁**：

- `DocumentSession.locked` + `setLocked()`（`current-document.ts`）；
- `GET/POST /api/struct/lock`（`{locked:true|false}`，非法字段 400）；
- `/api/struct/state` 的 `locked` 与服务端锁一起下发；
- 锁定态：修改类工具 / undo/redo 拒绝（200 + `{ok:false}` + 可操作文案）、
  HTTP 撤销/重做 409 `model-locked`、构件/荷载/定义编辑路由 409 兜底；
  只读工具与求解不受影响。

**它还不是界面锁的自动镜像**：`bio:struct-lock-changed` 目前没有同步到
`POST /api/struct/lock`，所以"在界面上点锁定"不会自动锁住 AI 工具；验收里
的服务端锁是通过该端点显式设置的。这是有意为之的第一步（服务端态 + 工具拒绝
先成立），下一步是把锁切换事件接到端点，并处理"求解后自动锁定"与 AI 工具
撤销/重做的交互（见 §8 遗留）。

## 6. 事件 / profile

- 所有编辑走 `service.edit()` 或 `undoRequest` 的 `service.open()`，
  与 HTTP 一样发 `struct/document-changed`；SSE 推动界面刷新，结果按
  `inputHash` 失效。工具没有第二条写文档路径。
- profile 过滤沿用网关能力表：`struct.* → structAnalysis`。
  struct = 15 CAD（客户端）+ 16 服务端；cad-only = 15 CAD + 0 服务端。
  切换 profile 时 `host.bio.tools` 不重建，但每次 `/api/tools` 与
  `/api/tools/call` 都按**当前** capabilities 过滤；cad-only 下不可见也不可调。

## 7. 验证

### 单测

```
node --test examples/bio-demo-web/src/struct-tools-edit.test.ts   # 15
node --test examples/bio-demo-web/src/struct-history.test.ts       # 30
node --test examples/bio-demo-web/src/tool-gateway.test.ts         # 17
node --test examples/bio-demo-web/src/*.test.ts                     # 560（基线 538 + 22）
```

全仓验证（2026-11-26 实跑）：`pnpm test` 通过
（src 2767 / test 265 / workbench 770 / demo 560，0 fail）；
`pnpm run typecheck` 通过；i18n 覆盖率 **63.3%**（≥ 63.3% 门槛）。

覆盖的决策点：参数校验、成功变更、恰好 +1 历史、批量一步、undo/redo 恢复、
失败不记步、无变化不记步、锁定拒绝（工具 / HTTP 撤销 / 编辑路由）、
不支持字段显式错误、非 struct profile 403、网关 confirmed 要求
（缺 / 写进 arguments / 类型不对）、只读 confirmed 恒 false、不可逆仍拒绝。

### 真机（`p89-acceptance.mjs`，5155/5311）

57/57 PASS，日志 `p89-verify-log.txt`。关键路径：

1. `/api/tools` 16 条（8 read + 8 reversible），reversible 缺 confirmed 403；
2. AI 面板 31 个工具（15 CAD + 16 struct，header 显示来源数量）；
3. 真实模型 tool_calls：`get_document` → `update_member`（截面 #6 / 细分 4 /
   j 端释放 ry rz）→ 提案卡应用 → B1 真的改、历史 +1、标签正确；
4. **应用内 Ctrl+Z**（B1 回到 300×600、撤销栈空）→ **Ctrl+Y**（回到 400×400）
   —— 与工具写的是同一份 `DocumentSession`；
5. `add_load`（风载样式 +1 条）→ `run`（femrs，3 工况）→ `check`（不产生历史步）；
6. `struct.undo` → 只回退荷载那一步（构件修改仍在）；`struct.redo` → 恢复；
7. 服务端锁：工具 / HTTP 撤销 / 编辑路由全拒、state 下发 locked=true，
   解锁后同一调用成功；
8. cad-only：网关 0 条、面板 15 个 CAD、16 个 struct 全消失；切回 struct 恢复；
9. 控制台 0 error（503 除外）、页面无意外 4xx/5xx。

截图：`p89-01-tool-list.png`（header 15/16 + 工具清单）、
`p89-01b-tool-list-server.png`（补充：16 个服务端工具全貌）、
`p89-02-update-member.png`（AI 改 B1，树中截面变 400×400）、
`p89-03-add-load-run.png`（加荷载 + 求解 + 验算）、
`p89-04-undo.png`（工具撤销，荷载回退）。

## 8. 遗留 / 下一步

1. **界面锁 → 服务端锁同步**：把 `bio:struct-lock-changed` 接到
   `POST /api/struct/lock`；同时处理求解后**自动锁定**与 AI 工具撤销/重做的
   交互（当前自动锁只在客户端，服务端锁仍为 false，验收里如实断言了这一点）。
2. **项目级保存 / 打开 / 导出工具**：本阶段只做内存可逆编辑；
   写盘 / 删除不可恢复操作不开放（`irreversible` 仍 403）。
3. **`struct.update_member` 的 taper**：文档层变截面仍走导入/专门入口，
   工具显式拒绝而不是静默丢弃。
4. **无界面会话身份**：服务端锁是进程级、无鉴权；多用户部署需要会话身份。
5. **AI 工具撤销后的客户端锁态**：服务端 `undo/redo` 走 `open()` 发
   `document-changed`，不经过桥接层的 `bio:document-replaced`，因此界面锁不会
   自动解除。接入服务端锁同步时一并处理。
