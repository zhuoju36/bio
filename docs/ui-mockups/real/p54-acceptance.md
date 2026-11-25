# 模型锁定 / 解锁（P54 / feat-model-lock）

> 截图与日志来自**真实浏览器**：Playwright + 本机缓存的 Chromium 打开
> `examples/bio-demo-web`（端口 **5195**，本 worktree `feat-model-lock`，基线
> `343fa67`）后逐条操作。控制台错误见 [`p54-console-errors.txt`](p54-console-errors.txt)
> （本次为 **0** 字节 = 0 错误）；同一次会话的实测值落盘在
> [`p54-verify-log.txt`](p54-verify-log.txt)，脚本是
> [`p54-acceptance.mjs`](p54-acceptance.mjs)。

## 一句话

锁上之后**所有改文档的入口失效**（按钮仍可点，点下去给一句可读原因），
**查看、选择、视图、结果、出图、求解全部照常**；解锁恢复。
对应 SAP2000 的 **Set Model Lock**。

## 设计（v1）

- **会话级状态，不进文档、不进 schema、不持久化**：`ProjectDocument` 一个字段都
  没加。刷新页面即解锁；锁不随文件保存。
- 权威状态在工作台 store：`packages/bio-plugin-struct-workbench/client/store.js`
  的 `state.locked` + `setLocked(value)`；切换时派发窗口事件
  `bio:struct-lock-changed`，`detail = { locked }`。
- 视口插件不 import 工作台：`packages/bio-plugin-struct/client/store.js` 的
  `locked` 只是**镜像**，由 `lock-guard.js` 的 `installLockMirror()` 监听同一事件
  维护，状态变化会 `emit()`，视口据此退出绘制态并重绘。
- 文档被整份替换（`bio:document-replaced`）或文件页打开/导入/另存为
  （`bio:document-opened`）时**自动解锁**（锁属于旧模型），并用通知条说一句
  「文档已替换，模型锁已自动解除」。
- 功能区「模型」页「编辑」组末尾一条 `struct.model.toggle-lock`，标题动态
  「锁定模型 / 解锁模型」，图标 lock / unlock（锁状态变化时重注册，因为
  `bio-ui` 的 `icon` 是注册时快照的字符串）。中英词条都在。
- 锁定后状态栏有一句**持久**提示（不是 6 秒命令回声）：
  「模型已锁定 · 编辑已停用（模型页 → 解锁）」。
- **「编辑」组当前只有锁定这一条**：基线没有撤销/重做功能区按钮（撤销是宿主
  `app.js` 绑的 Ctrl+Z，服务端只有单步撤销、没有 redo）。任务要求的「与撤销/重做
  同组」落在新建的 `model` 页 `edit` 组里；以后真的把撤销/重做做成功能区命令时，
  它们应在同一组，并且同样走 `undo` / `redo` 守卫。

### 一个判定函数，不散落 if

| 侧 | 入口 | 动作枚举 |
|---|---|---|
| 工作台 | [`model-lock.js:91`](../../../packages/bio-plugin-struct-workbench/client/model-lock.js#L91) `canEditModel(context, action)` | `property-apply` / `table-edit` / `dialog-save` / `tree-delete` / `undo` / `redo` / `generate` |
| 视口 | [`lock-guard.js:69`](../../../packages/bio-plugin-struct/client/lock-guard.js#L69) `canEditViewport(store, action)` | `draw` / `delete` / `drag` / `duplicate` / `link` / `isolate` |

两条守卫都对**未知动作 fail-closed**（拼错动作名不会静默放行）；`locked` 缺字段 /
非布尔按未锁定（锁定是显式会话态，不会因为读不到状态把界面变只读）。

**兜底**：工作台 `index.js:519` 用
[`withModelLock()`](../../../packages/bio-plugin-struct-workbench/client/model-lock.js#L184)
包住服务面写方法（`save*` / `generate*` / `undo`）。锁定期间这些方法**原函数
一次都不调用**，直接返回 `{ ok:false, error:{ code:'model-locked', message } }`；
既有对话框/表格/树本来就会显示 `error.message`，所以漏掉入口检查也发不出写请求。
属性面板的 β / 偏心走直接 `fetch`（不经过 source），因此在
[`properties.js:342`](../../../packages/bio-plugin-struct-workbench/client/properties.js#L342)
单独检查，锁定期间**零 fetch**。

### 守卫入口清单（文件:行）

工作台：

| 入口 | 位置 | 动作 |
|---|---|---|
| 属性 β / 偏心保存（行内 + 提交函数） | `properties.js:342`、`:591` | `property-apply` |
| 底栏荷载表删除 | `tables.js:1827` | `table-edit` |
| 右栏荷载面板：荷载 / 样式 / 工况 / 组合删除 | `loads.js:282`、`304`、`330`、`355` | `tree-delete` |
| 模型树：支座 / 孤立节点删除 | `object-actions.js:50` | `tree-delete` |
| 模型树/属性：连接编辑 / 删除 | `link-model.js:205`、`230` | `dialog-save` / `tree-delete` |
| 工况树：编辑 / 删除工况、删除组合 | `case-tree.js:391`、`420`、`453` | `tree-delete` / `dialog-save` |
| 「荷载」页：打开样式/工况/组合对话框、删除选中荷载 | `load-commands.js:228`、`385` | `dialog-save` / `tree-delete` |
| 「荷载」页：生成组合 | `load-commands.js:318` | `generate` |
| 「定义」页：材料/截面/工况/组合/施加荷载 | `index.js:168`、`192`、`264`、`289`、`393` | `dialog-save` |
| 「模型」页：轴网生成 | `index.js:329` | `generate` |
| 定义库导入命令 | `library-commands.js:76`、`95` | `dialog-save` |
| 文件页「导入库」 | `file-commands.js:1493` | `dialog-save` |
| 服务面写方法兜底 | `index.js:519`（`withModelLock`） | 由方法/载荷映射 |
| 服务面 write 方法本身 | `model-lock.js:184` | `dialog-save` / `tree-delete` / `generate` / `undo` |

视口：

| 入口 | 位置 | 动作 |
|---|---|---|
| 进入绘制态（构件/节点/支座、连接） | `viewport.js:4700` | `draw` / `link` |
| 构件、支座参数对话框提交 | `viewport.js:3505`、`4106` | `draw` |
| 连接对话框提交（新建/编辑） | `viewport.js:3873` | `link` |
| 孤立节点创建 | `viewport.js:4739` | `isolate` |
| 构件/板墙删除（Delete、右键、树派发） | `viewport.js:4332` | `delete` |
| 支座释放 | `viewport.js:4463` | `delete` |
| 连接删除（右键/树派发） | `viewport.js:4501`、`3964` | `delete` |
| 孤立节点删除 | `viewport.js:4525` | `delete` |
| 锁定后自动退出绘制态 | `viewport.js:5305` | — |
| 镜像安装 | `store.js:238`（`locked`）、`:1126` | — |

宿主（演示 app）：状态栏持久提示 + Ctrl+Z 守卫在
`examples/bio-demo-web/public/app.js:354`、`:380`、`:449`——宿主直接持有未包装的
数据源，插件的 `withModelLock` 兜不到 Ctrl+Z，所以这里单独检查。

## 允许 / 禁止矩阵

| 类别 | 具体 | 锁定后 | 实现 |
|---|---|---|---|
| 选择 | 画布点选、框选、Shift/Ctrl 多选、模型树选择 | **允许** | 无守卫 |
| 视图 | 切视图页、显示点线/实体、图层开关、相机预设、缩放、工作平面 | **允许** | 无守卫 |
| 结果 | 结果视图（变形/内力/应力/振型）、云图、工况切换、结果表 | **允许** | 无守卫 |
| 求解 | 求解 / 重算（不改文档）、验算 | **允许** | 只读 + `/api/solve` |
| 输出 | 导出 CSV、截图 | **允许** | 无守卫 |
| 帮助/设置 | 帮助、语言、显示偏好 | **允许** | 无守卫 |
| 属性 | β / 偏心应用与保存 | **禁止** | `property-apply` |
| 表格 | 表格行内写操作、删除荷载行 | **禁止** | `table-edit`（删除经 source 兜底也映射为删除） |
| 树 | 删除构件/板墙/支座/连接/孤立节点/工况/组合 | **禁止** | `tree-delete` + 视口 `delete` |
| 对话框 | 材料/截面/工况/组合/时程/荷载/连接保存 | **禁止** | `dialog-save` + source 兜底 |
| 撤销/重做 | Ctrl+Z 撤销；重做（v1 无界面入口） | **禁止** | `undo` / `redo` + app 守卫 |
| 生成 | 轴网生成、组合生成 | **禁止** | `generate` |
| 绘制 | 构件、节点、支座、连接、孤立节点 | **禁止** | `draw` / `link` / `isolate` |
| 拖动/复制 | 拖动/移动、复制对象 | **禁止（策略已定）** | `drag` / `duplicate`；**v1 视口没有这两个入口**，见下 |

锁定期间**不发任何写请求**：工作台写路径全部经过 `source` 兜底，视口写路径全部
经过带守卫的 `postDraw` 调用点。真实浏览器实测锁定阶段新增写请求 **0 条**。

## 测试

```bash
# 基线（本 worktree 已构建，node_modules 已装）
node --test packages/bio-plugin-struct/client/*.test.js
#   392 → 399（新增 lock-guard.test.js 7 条），全绿
node --test packages/bio-plugin-struct-workbench/client/test/*.test.js
#   618 → 632（新增 model-lock.test.js 14 条），全绿
```

新增测试钉住：

- `model-lock.test.js`：7 个写动作的允许/禁止矩阵；未知动作拒绝；
  `setLocked` 幂等 / 非法值忽略 / 事件只派发一次；视口镜像同步；
  `document-replaced` / `document-opened` 自动解锁并提示；锁定/解锁标题与图标；
  中英词条；`withModelLock` 锁定时原写方法**零调用**；属性保存锁定时**零 fetch**；
  命令注册/重注册/注销。
- `lock-guard.test.js`：6 个视口写动作矩阵（含 `drag`）；查看类动作不在编辑清单；
  镜像只接受布尔；事件到达/卸载/畸形载荷；提示含「模型」页解锁路径。

类型检查（实际执行）：

```bash
./node_modules/.bin/tsc -b                       # 全仓构建通过
tsc --noEmit -p packages/bio-plugin-struct-workbench/tsconfig.test.json
tsc --noEmit -p packages/bio-plugin-struct/tsconfig.test.json
# 两个包的目标 tsconfig 通过；全量 pnpm run typecheck 见下节实测
```

i18n 覆盖率：

```bash
node scripts/i18n-coverage.mjs
# 已收录 1546 条（59.4%），基线要求 ≥ 59.1%
```

## 真实浏览器验收（30 条断言全过、控制台 0 错误）

环境：本 worktree + `PORT=5195 BIO_DATA_DIR=/tmp/bio-p54`，Playwright Chromium。
脚本同时监听所有 `POST /api/struct/*`（排除只读的 preview / validate）作为
**写请求计数**。

| 场景 | 实测 |
|---|---|
| 首屏 | 门式刚架 4 根构件；控制台 0 错误；启动时 1 条 `/api/struct/open`（基线，不计入锁定阶段） |
| 点「锁定模型」 | 状态栏「模型已锁定 · 编辑已停用（模型页 → 解锁）」；按钮变「解锁模型」；新增写请求 **0** |
| 锁定时点「构件」「节点」 | 进入绘制态被拦；提示「模型已锁定：解锁后才能绘制构件/节点/支座（工具栏「模型」页 → 解锁）」；按钮标题不变 `✓` |
| 锁定时选 B1 + `Delete` | 模型树仍可选中（`is-selected`）；构件数仍 4；提示「解锁后才能删除对象…」；写请求 **0** |
| 锁定时切结果视图 | 弯矩 `M_z`、变形视图均可切换（按钮 `✓`）；F5 求解正常完成 |
| 锁定阶段合计 | 写请求 **0** |
| 解锁 | 状态栏「模型已解锁 · 编辑恢复」；按钮变回「锁定模型」 |
| 解锁后删除 B2 | 构件 4→3（真实 `POST /api/struct/members`） |
| `Ctrl+Z` | 构件 3→4（真实 `POST /api/struct/undo`） |
| 解锁后绘制 | 「构件」工具两次点击 → 参数对话框 → 确定；构件 4→5（真实 `POST /api/struct/members`） |
| 控制台 | **0 错误** |

解锁后写请求序列（`p54-verify-log.txt`）：
`["/api/struct/members","/api/struct/undo","/api/struct/members"]`——与
删除、撤销、绘制三次用户动作一一对应。

### 截图

- [`p54-01-locked.png`](p54-01-locked.png)：锁定后「编辑」组按钮变「解锁模型」，
  状态栏持久提示。
- [`p54-02-blocked-toast.png`](p54-02-blocked-toast.png)：锁定时点「构件」——
  画布顶部提示条 + 右下 toast 同时给出解锁路径，未进入绘制态。
- [`p54-03-unlocked.png`](p54-03-unlocked.png)：解锁后按钮恢复「锁定模型」，
  状态栏「模型已解锁 · 编辑恢复」。
- [`p54-05-drawn.png`](p54-05-drawn.png)（附加证据）：解锁后实际画出构件 #12，
  模型树 5 构件、结果标记「已过期」（文档真的变了）。

## 遗留边界（如实写明，不是 TODO 占位）

1. **HTTP 直调绕得过**。v1 没有会话身份，服务端不检查锁；直接
   `POST /api/struct/members`、`/api/struct/generate` 等仍然会写文档。本锁只是
   **客户端界面层**的编辑闸门。真要防住脚本/外部工具，需要服务端会话身份 +
   鉴权 + 写入口统一检查，那是另一个任务。
2. **锁不随文件保存**，也不持久化：刷新页面即解锁；换浏览器/新标签页互不影响。
   文档 schema 与 `ProjectDocument` 未改动。
3. **只对当前 profile 的两个客户端插件生效**。其它客户端（如 CAD 插件）不消费
   `bio:struct-lock-changed`；换 profile 后行为取决于该 profile 的插件。
4. **`drag` / `duplicate` 只有策略没有入口**：v1 视口还没有拖动修改几何、复制
   对象的 UI。守卫把动作与文案先定下来（测试矩阵覆盖），未来接入口时必须调用
   `canEditViewport(store, 'drag'|'duplicate')`，不允许另写 if。
5. **重做没有界面入口**：服务端只有单步撤销（`POST /api/struct/undo`），没有
   redo。矩阵里的 `redo` 是给未来入口预留的，锁定时同样拒绝。
6. **自动解锁的触发面**：宿主 `bio:document-replaced`（打开工作区/生成/撤销）与
   文件页 `bio:document-opened`（打开/导入/另存为）。若未来新增换文档路径却
   不广播这两条事件，锁会保留到下一次动作——所以换文档路径必须沿用这两条事件。
7. **状态栏提示是演示宿主的实现**：`app.js` 监听锁事件并把提示放状态栏；换宿主
   时不保证有状态栏，但命令本身仍会用 `api.notify` 给出反馈。

## 复现命令

```bash
cd /home/zhuoju36/software-automation/bio-wt/lock
pnpm install --offline
./node_modules/.bin/tsc -b
node --test packages/bio-plugin-struct/client/*.test.js
node --test packages/bio-plugin-struct-workbench/client/test/*.test.js

# 真机验收
PORT=5195 BIO_DATA_DIR=/tmp/bio-p54 node examples/bio-demo-web/server.ts &
node docs/ui-mockups/real/p54-acceptance.mjs
```

脚本退出码 0、30/30 通过、`p54-console-errors.txt` 为空即验收通过。
