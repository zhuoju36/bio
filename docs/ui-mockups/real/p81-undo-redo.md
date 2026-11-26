# P81：结构模型编辑的完整撤销 / 重做

分支 `feat-undo-redo`（基线 `731d7b8`）。
工作目录 `/home/zhuoju36/software-automation/bio-wt/undo-redo`；主工作副本与 `femrs` 未改动。

## 结论

- 历史从"只有一次整模型替换的撤销点"升级为**服务端会话级、快照式 undo/redo 双栈**：
  一步 = 操作前文档快照 + 用户可见操作名；撤销 / 重做在两侧栈之间搬运。
- **所有文档修改端点**都在路由层统一记账（材料 / 截面 / 荷载 / 构件 / 节点 / 支座 /
  连接 / 生成替换），不再由每个 handler 各写一份；清结果、单个工况结果删除、
  求解**不进**历史。
- 一步的粒度：**一次用户动作 = 一步**。对话框"应用"是 1 个请求；多选 / 批量由
  客户端用同一个 `historyGroup` 把 N 个请求合并成 1 步；轴网生成（generate + open）
  是 1 步；不按构件拆步，也不按时间窗口猜"看起来像一批"。
- 容量：默认 **30 步 / 栈**、**200 MB 合计**；超限淘汰最旧（先撤撤销栈），
  `dropped` 只做诊断，界面不报错；单份快照就超上限时仍保留（可撤自己）。
- redo 语义：任何**新编辑清空重做栈**；撤销 / 重做本身不产生新步；
  切工作区 / 文件页打开 / 换工作区文档**清空两栈**；轴网生成替换保留一步
  （旧 `/api/struct/undo` 语义不退化）。
- 锁定：撤销 / 重做与其它写入口同口径被拦——界面**零请求**并给可读原因；
  服务端接受调用方明示的 `locked: true` 并返回 409（不调用 `open()`），
  但锁仍是客户端会话态，本次**不**改成服务端权威。
- 结果过期：撤销 / 重做恢复文档时用 `open(..., { preserveResults: true })`，
  最近一次结果缓存保留，是否仍有效**只由既有 `inputHash` 判定**；不偷偷重算。
  换回求解时的那份文档 → 结果重新可用；换回别的状态 → 界面显示「结果已过期」。
- 客户端：`Ctrl+Z` / `Ctrl+Y` / `Ctrl+Shift+Z`（输入框内不抢）、功能区「建模 →
  编辑」组大按钮「撤销 / 重做」（与既有「锁定模型」同组，enabled 读
  `/api/struct/state.history`）、`已撤销：… / 已重做：…` 提示、桥接层
  `redo()` / `history`。
- 真机验收 **60 / 60** 通过（端口 5164，Playwright Chromium，门式刚架；
  真实求解、真实撤销 / 重做请求）。

## 1. 服务端历史（权威）

实现：

| 位置 | 职责 |
|---|---|
| `examples/bio-demo-web/src/current-document.ts` | `DocumentSession` 持双栈、上限、淘汰、归属恢复 |
| `examples/bio-demo-web/src/struct-history.ts` | 一步的判定与标签（`recordEditRequest` / `describeOperation`）、批次键、字节估算、`stateWithHistory` |
| `examples/bio-demo-web/src/struct-undo.ts` | `undoRequest` / `redoRequest`：锁定 / 空栈 / 失败语义、`preserveResults` 恢复 |
| `examples/bio-demo-web/server.ts` | 路由层统一调用 `recordEditRequest`；`/api/struct/undo|redo`；state 快照拼 `history` |

### 1.1 覆盖端点清单

**进历史**（写成功后由 `recordEditRequest` 记一步，标签见 §1.3）：

| 端点 | 动作 | 说明 |
|---|---|---|
| `POST /api/struct/members` | create / update / remove | 点画 / 属性面板 / 删除（含级联） |
| `POST /api/struct/nodes` | create / remove | 孤立节点 |
| `POST /api/struct/restraints` | create / update / remove | 支座 |
| `POST /api/struct/links` | create / update / remove | 连接（Link） |
| `POST /api/struct/loads` | add / update / remove | 施加 / 改 / 删荷载 |
| `POST /api/struct/patterns` | create / update / remove | 荷载样式 |
| `POST /api/struct/load-cases` | create / update / remove | 工况 |
| `POST /api/struct/load-combinations` | create / update / remove | 组合 |
| `POST /api/struct/definitions/material` | create / update / delete | 材料 |
| `POST /api/struct/definitions/section` | create / update / delete | 截面 |
| `POST /api/struct/definitions/import` | 导入 | 从库导入材料 / 截面 |
| `POST /api/struct/open` | 仅"非夹具文档整份替换" | 轴网生成（标签「轴网生成」）或外部替换（「替换模型」） |

**不进历史**（显式决策，不是漏了）：

| 端点 / 行为 | 原因 |
|---|---|
| `POST /api/struct/case-results` | 删单条工况结果改的是结果缓存，不是文档（ADR-0024 §2 规则 4） |
| `POST /api/struct/results/clear` | 解锁前清结果，同样不是文档内容（ADR-0017 §一） |
| `POST /api/solve` | 只产生结果，不改文档；结果是否过期由 `inputHash` 判定 |
| `POST /api/struct/document/open`（文件页打开） | 按任务默认值：**打开清空历史**，不产生撤销步 |
| `POST /api/struct/document/validate` | 只读 |
| `POST /api/struct/preview-generate` | 只读预演 |
| `POST /api/struct/generate` | **纯函数**：只返回文档，不写工作台；真正替换发生在随后 `/api/struct/open`，那一步记「轴网生成」 |
| `POST /api/workspace/save` 等 | 写磁盘文件，不改工作台当前文档 |

### 1.2 一步的粒度

| 用户动作 | 网络请求 | 历史步数 | 机制 |
|---|---|---|---|
| 点画一根构件 / 改一个属性 | 1 | 1 | 直接压栈 |
| 对话框"应用"（多字段） | 1 | 1 | 同上 |
| 轴网生成（对话框确认） | generate + open | **1** | generate 记"刚生成的 guid"，open 记一步「轴网生成」；open 后标记消费，不会污染下一次打开 |
| 多选 N 根批量删除 / 批量释放 / 批量改释放 | N | **1** | 客户端一次动作生成一个 `historyGroup`，N 个请求都带；服务端只压**第一次请求前**的快照，后续请求只更新批量标签 |
| 不相干的两步编辑 | 2 | 2 | 没有 group，不猜"时间上相邻" |

> 批量合并是**协作式**的：仓库里会循环发 N 个单实体请求的调用点已全部带 group
> （视口多选删除 `deleteMembersByIds`、批量释放 `releaseSupportsByIds`、
> 属性面板多选端部释放 `createReleasesController.toggle`）。第三方脚本不带
> `historyGroup` 时，N 个请求就会各算一步——服务端不会按时间窗口合并。

请求体里的两个**传输层可选字段**（`membersRequest` 等编辑函数不看它们）：

```jsonc
{
  "action": "update", "id": 2,
  "historyGroup": "0f2c…",                     // 同一次用户动作的合并键（≤128 字符）
  "historyLabel": "修改 4 根构件的端部释放"     // 批量动作的用户可见标签（≤80 字符）
}
```

### 1.3 标签（`describeOperation`）

服务端按端点 + 请求体 + **操作前文档**生成中文标签，例如：

- `新建构件`、`删除构件 #2（含引用）`、`修改构件 B1（#2）的细分段数`、
  `修改构件 B1（#2）的端部释放`、`修改构件 B1（#2）的方位角`；
- `新建节点` / `删除节点 #0`、`新建支座` / `修改支座 #8` / `删除支座 #9`、
  `新建连接` / `修改连接 #3` / `删除连接 #3`；
- `施加荷载（nodal）` / `修改荷载（line）` / `删除荷载`、
  `新建荷载样式「风载」`、`修改工况「恒载」`、`删除组合「基本组合」`；
- `新建材料「C40」`、`修改材料 C30（#5）`、`删除截面 300×600（#7）`、
  `导入材料定义`；
- `轴网生成` / `替换模型`（整份替换）；
- 批量动作使用客户端给的 `historyLabel`（如 `修改 4 根构件的端部释放`、
  `删除 3 个构件`、`释放 2 个支座`），比第一次请求的单步标签准确。

畸形请求体（缺 action / 非对象 / 未知端点）不抛异常，退回 `编辑模型` 这类
笼统标签——记账失败会让一次成功编辑**没有撤销点**，比标签不精确更糟。

### 1.4 上限与内存

```
DEFAULT_HISTORY_STEPS = 30        // 每栈步数上限
DEFAULT_HISTORY_BYTES = 200 MB    // 两栈快照合计估算字节
```

- 快照大小按 `JSON.stringify(document)` 的 **UTF-8 字节数**估算（文档以数字 /
  结构为主，名称只占少数）。实测 9800 构件合成文档快照 **888 322 B**、
  `recordStep` **25 ms**、撤销（`open()` 恢复 9800 构件）**约 1.5 s**；
- 步数上限**每栈独立**；内存上限是**两栈合计**。超限时优先淘汰撤销栈最旧，
  撤销栈只剩一步时淘汰重做栈最旧；**刚压入的一步永远保留**（单份快照超上限时
  也能撤自己）；
- `history.dropped` 如实计数被淘汰的步数（诊断用）；界面**不因此报错**——
  撤销少一步比整块界面弹红更接近"历史被覆盖"的常见语义；
- 历史是**进程内内存**：不持久化、不跨会话、不跨工作区（本任务明确不做）。

## 2. API 形状

### `POST /api/struct/undo`、`POST /api/struct/redo`

请求体可空；可选 `{ "locked": true }` 表示调用方明示锁定（见 §3）。

成功 `200`：

```json
{
  "ok": true,
  "direction": "undo",
  "label": "修改材料 C30（#5）",
  "origin": "fixture",
  "document": { "guid": "…", "name": "门式刚架" },
  "members": 4,
  "scope": "edit",
  "canUndo": true,
  "canRedo": true
}
```

`scope` 与旧实现的 `'edit' | 'replacement'` 完全兼容；新增 `direction` / `label` /
`canUndo` / `canRedo`，旧客户端读旧字段照常工作。

可操作失败 `409`（不改变文档、不产生历史）：

```json
{
  "ok": false,
  "error": {
    "code": "nothing-to-undo | nothing-to-redo | model-locked | undo-failed | redo-failed",
    "message": "没有可撤销的操作：历史里没有编辑或模型替换；打开文档 / 切换工作区会清空历史。",
    "field": "document"
  },
  "canUndo": false,
  "canRedo": false
}
```

- `nothing-to-*`：栈空（不是 500）；
- `model-locked`：请求体 `locked: true`，服务端**不调用** `open()`；
- `undo-failed` / `redo-failed`：工作台拒绝换文档（正在求解等），这一步**放回栈里**
  可重试；错误 message 保留服务端原文。

其它：`400` 请求体不是合法 JSON；`503` 当前 profile 没装结构工作台。

### `GET /api/struct/state`（新增 `history`）

```json
{
  "history": {
    "canUndo": true,
    "canRedo": false,
    "undoLabel": "修改构件 B1（#2）的细分段数",
    "undoSteps": 2,
    "redoSteps": 0,
    "bytes": 3489,
    "stepsLimit": 30,
    "bytesLimit": 209715200,
    "dropped": 0
  }
}
```

`undoLabel` / `redoLabel` 只在栈非空时出现。历史属于**会话**而不是文档，所以
在路由层拼到快照上（`stateWithHistory`），每次请求读当前栈顶，不受快照并发
去重缓存影响。

## 3. 锁定 / 结果过期 / 切换工作区

### 3.1 锁定

- 权威锁仍在**客户端会话**（`packages/bio-plugin-struct-workbench/client/model-lock.js`），
  本次**没有**把它改成服务端状态（不改变锁定语义）。
- 界面：快捷键与功能区命令都会先判锁，锁定期间**零撤销 / 重做请求**，提示
  `模型已锁定 · 编辑已停用（模型页 → 解锁）`；功能区按钮**不禁用**（锁定不是
  界面坏了），点下去给原因。
- 服务端：接受请求体 `{ "locked": true }`，返回 409 `model-locked`，一次
  `open()` 都不调用。锁不在服务端存储，这个字段是给绕过界面的脚本 / 工具调用
  的**兜底口**；真实 UI 请求根本不带它（界面已经拦住）。这一点在报告里如实
  写明，不是"服务端真锁"。

### 3.2 结果过期（不改既有机制）

- 撤销 / 重做恢复文档走 `open(document, { mode: 'editable', preserveResults: true })`；
  `OpenDocumentOptions.preserveResults` 只是**保留最近一次结果缓存**，是否有效仍由
  既有 `inputHash` 判定：
  - 换回求解时的那份文档 → 哈希一致 → 结果重新可用（不必重算）；
  - 换回任何其它状态 → `stale = true`，`result()` 返回 `undefined`，
    结果区显示「结果已过期」，**一个旧数字都不显示**；
  - 撤销 / 重做**不触发求解**。
- 默认 `open()`（打开 / 切工作区）仍然清空结果缓存，行为不变。
- 阶段结果（`#lastStagedRun`）在 `preserveResults` 下也清掉：它有自己的哈希且
  描述旧 store 的输入，跨 store 复用会误判有效。

### 3.3 打开 / 切换工作区

| 事件 | 历史 |
|---|---|
| 打开夹具（切工作区） | 清空两栈 |
| 文件页打开（`/api/struct/document/open`） | 清空两栈（任务默认值：打开不产生撤销步） |
| 打开另一工作区的磁盘项目（workspace id 变了） | 清空两栈（不跨工作区撤销） |
| 轴网生成替换（`/api/struct/open` 打开刚生成的文档） | **记一步**「轴网生成」：旧 `/api/struct/undo` 语义不退化 |
| 同一份文档被重开（guid 相同） | 历史不动 |
| 编辑 | 压撤销栈、**清空重做栈** |

> 页面刷新会重新 open 一次工作区文档；若这份文档源自夹具（guid 被会话记住），
> 会按"切工作区"清空历史。历史本来就是进程内会话状态，刷新后从零开始符合预期。

## 4. 客户端

### 4.1 桥接层（`examples/bio-demo-web/public/struct-workbench-bridge.js`）

- 数据源新增 `history` getter：解析 `/api/struct/state.history`，**fail-closed**
  （缺字段 / 非对象 / `canUndo !== true` → 不能撤）；`parseHistoryState` 导出供测试。
- `createStructUndoClient` 扩展为 `{ undo(), redo() }`，共用一套请求 / 错误折算；
  成功后 `source.reload()`（按钮 enabled 跟着新栈）再广播一次
  `bio:document-replaced`（视口重拉 `/api/state`），不轮询、不重复请求快照。
- 端点常量：`HISTORY_ENDPOINTS = { undo, redo }`；`GENERATE_ENDPOINTS.undo` 保留兼容。

### 4.2 快捷键（`examples/bio-demo-web/public/app.js`）

| 键 | 行为 |
|---|---|
| `Ctrl+Z` / `Cmd+Z` | 撤销 |
| `Ctrl+Y` / `Cmd+Y` | 重做 |
| `Ctrl+Shift+Z` / `Cmd+Shift+Z` | 重做 |

- 焦点在 `input` / `textarea` / `select` / `contenteditable` 内**不接管**（留给
  输入框自己的撤销）；
- 锁定态不请求，给锁定提示；
- 提示条：`已撤销：{label}` / `已重做：{label}`；失败原样显示服务端 message。
- 宿主在 `document-changed` / `result-changed` 上刷新功能区时改为
  `queueMicrotask(() => ribbon.refresh())`：工作台插件的 `store.refresh()` 在同一个
  事件里更新 `state.history`，而宿主回调注册更早；延后一拍让 enabled() 读到新状态
  （否则撤销 / 重做按钮要等下一次事件才亮，实测会假失败）。

### 4.3 功能区（`packages/bio-plugin-struct-workbench/client/`）

- 新增 `history-commands.js`：`struct.edit.undo` / `struct.edit.redo`，都在
  「建模」页 `group: 'edit'`（与既有「锁定模型」同组），大按钮，order 5 / 6，
  `enabled()` 读 `store.state.history`，`disabledReason()` 说明"栈空"或"宿主缺接口"。
- store 新增 `state.history`（`readHistory` fail-closed）并在每次 `refresh()` 重读；
- `model-lock.js` 的写方法兜底闸门补上 `redo`（锁定期间即使命令漏判也发不出请求）；
- 命令执行成功后 `store.refresh()` + 功能区 refresh；提示条与服务端 label 一致。
- 新增词条（中英成对）：`workbench.edit.*`、`workbench.group.edit`（沿用）、
  `workbench.properties.releases.history-many`、`struct.viewport.history-*`；
  平台词条 `status.undo.* / status.redo.*`。

### 4.4 批量动作的分组

- 视口多选删除 / 批量释放：每次用户动作生成一个 `historyGroup`，把
  `historyGroup` + `historyLabel` 放进每个请求体；
- 属性面板多选端部释放：同一件事，N 个成员请求共享 group；
- 撤销一次 → 整批回到动作之前（真机验收 4 根构件、4 个请求、1 步历史）。

## 5. 测试

| 套件 | 基线 | 现在 | 新增 |
|---|---|---|---|
| `node --test packages/*/src/*.test.ts` | 2656 | **2658** | +2（workbench `open({preserveResults})` 两个用例） |
| `node --test packages/*/test/*.test.js` | 259 | **259** | 0 |
| `.../bio-plugin-struct-workbench/client/test/*.test.js` | 711 | **720** | +9（`history-commands.test.js`：注册 / enabled / 执行 / 失败 / 锁定 / 重入） |
| `examples/bio-demo-web/src/*.test.ts` | 432 | **463** | +31（`struct-history.test.ts` 27：标签、每类端点 undo/redo、批量一步、上限/内存、9800 构件、打开/切工作区、锁定/空栈/失败、`preserveResults`；桥接 4：历史解析、redo、禁用/拒绝） |
| `packages/bio-struct-analysis` | 803 | **803** | 0 |
| `packages/bio-struct-model` | 489 | **489** | 0 |

```bash
pnpm run build            # tsc -b，通过
pnpm test                 # 2658 + 259 + 720 + 463，全过
pnpm run typecheck        # 21 个 test tsconfig + wording，全过
node scripts/i18n-coverage.mjs --check --threshold=0.6198   # 62.2%（≥ 61.9%）
node scripts/check-joint-node-wording.mjs                   # 无违规
```

服务端测试锁住的决策点（`struct-history.test.ts`）：

- 端点 × undo/redo（构件 create/update/remove、孤立节点、支座 create/update/remove、
  连接 create/remove、荷载 add/remove、样式/工况/组合、材料/截面 create/update/delete、
  库导入、生成替换）；
- 标签（含从操作前文档取实体名、畸形请求体不抛）；
- 多选批量（同 group → 1 步；不同 group → 每请求一步）；
- 重做栈被新编辑清空；多步往返的栈深与顺序；
- 步数上限 / 内存上限淘汰、`dropped` 计数、单份超限仍保留；
- 9800 构件快照字节 / 耗时；打开夹具 / 文件页打开 / 磁盘项目切换清空；轴网生成保留一步；
- 锁定拒绝（零 `open()`）、空栈可操作错误、撤销失败保留撤销点；
- 撤销 / 重做 `open()` 参数 = `{ mode: 'editable', preserveResults: true }`。

## 6. 真机验收

```bash
node docs/ui-mockups/real/p81-acceptance.mjs     # 端口 5164
```

脚本自起演示服务（`BIO_WORKSPACE_DIR=/tmp/p81-workspace`、`BIO_DATA_DIR=/tmp/p81-data`），
Playwright Chromium 真机操作，**60 / 60 checks PASS，控制台 0 error**：

| 检查 | 结果 |
|---|---|
| 基线：历史空、撤销 / 重做禁用 | PASS |
| 点画构件 → `Ctrl+Z` 消失（4 构件）→ `Ctrl+Y` / `Ctrl+Shift+Z` 恢复（5 构件） | PASS |
| 属性改 B1 细分段数 4 → 撤销删除 → 重做恢复 | PASS |
| 定义改材料 E（31 GPa）→ 撤销回 30 GPa → 重做 | PASS |
| 定义改截面 300×600 的 b（0.35 m）→ 撤销 0.3 → 重做 0.35 | PASS |
| 施加荷载（-10 kN/m）→ 撤销 → 重做 | PASS |
| 框选 4 根批量改端部释放：4 个请求同一 `historyGroup`、**历史 +1 步**、一次撤销全部回退 | PASS |
| 新编辑后重做栈清空、按钮禁用 | PASS |
| 输入框内 `Ctrl+Z` 不触发模型撤销 | PASS |
| 锁定态 `Ctrl+Z` / `Ctrl+Y` 被拦、零撤销请求、可读提示 | PASS |
| 求解 → 两次编辑 → 撤销到中间态：快照 `stale=true`、结果区「结果已过期」、旧数字不显示 | PASS |
| 切工作区（门式刚架 → 四边简支方板）：历史两栈清空、按钮禁用 | PASS |

> 结果过期一步为了观察"撤销后的过期态"，验收脚本只在该步让
> `/api/struct/results/clear` 返回成功但不清结果（P73「解锁即删结果」会先清掉缓存）；
> 撤销 / 重做本身走真实端点。见脚本内注释。

截图（`docs/ui-mockups/real/`）：

| 文件 | 内容 |
|---|---|
| `p81-01-undo-redo-buttons.png` | 「建模 → 编辑」组撤销 / 重做同时可用（两步历史撤销一步） |
| `p81-02-undo-member.png` | 点画构件后 `Ctrl+Z`：树 5→4、提示「已撤销：新建构件」 |
| `p81-03-redo-member.png` | `Ctrl+Y` 恢复构件：树 4→5、提示「已重做：新建构件」 |
| `p81-04-locked-blocked.png` | 锁定态 `Ctrl+Z/Y` 被拦的多条提示 + 状态栏锁定 |
| `p81-05-history-cleared.png` | 切工作区后撤销 / 重做禁用 |
| `p81-06-results-expired.png` | 撤销到中间态后结果区「结果已过期」红条 |

日志：`p81-verify-log.txt`。

## 7. 决策与遗留（如实说明）

1. **打开是否记录**：采用任务默认值——文件页打开 / 切工作区**清空历史、不产生
   撤销步**；只有"轴网生成替换"记一步。理由：打开是换工程不是编辑；但生成对话
   框明确承诺 Ctrl+Z，且旧 `/api/struct/undo` 只撤"替换模型"，不保留会让旧行为退化。
2. **服务端锁**：没有实现。锁仍是客户端会话态（v1 没有会话身份，见
   `model-lock.js` 文件头）；服务端只接受明示的 `locked:true` 并拒绝。要做真锁
   需要单独的会话身份 / 鉴权任务。
3. **历史不持久化**：按要求只做内存；刷新页面即从零开始。
4. **批量合并不做时间窗口猜测**：N 个请求必须由客户端带同一个 `historyGroup`。
   仓库内所有会循环发单实体请求的入口已接上；第三方脚本不带就逐请求一步。
5. **撤销走 `open()` 换 store**：工作台没有暴露命令栈 `undo()`，且 `edit()` 不做
   事务分组、`transaction()` 不允许嵌套（生成器自带事务）。所以撤销后工作台内部
   命令栈重建；用户可见语义（Ctrl+Z 回到上一步）完整，但"撤销之后再用工作台内部
   命令栈做别的"这类不可见状态不保证保留。
6. **阶段结果不随撤销保留**：只保留静态 `#lastRun`；阶段结果有自己的哈希且绑定
   旧 store 的输入，跨 store 复用会误判有效。
7. **9800 构件实测**：快照 888 KB / 25 ms，撤销恢复约 1.5 s（`open()` 的校验与
   派生成本，不是历史本身的开销）。上限 200 MB 下最多约 200 份这种规模快照，
   但 30 步上限先到。真实工程文档带荷载 / 组合 / 阶段会更大，按字节淘汰即是为此。
8. **`historyLabel` 由客户端提供**（仅批量动作）：服务端看不到"这次要改几个实体"，
   没有它时标签退化为第一次请求的单步名。标签长度上限 80 字符，超长忽略。
