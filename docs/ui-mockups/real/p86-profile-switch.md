# P86 受控 profile 切换（方案 A：服务端 dispose/apply + 客户端整页重载）

分支 `feat-profile-switch`，基线 `main@c9b6ab4`，验收端口 **5157**。
真机验收脚本 `p86-acceptance.mjs` 自起演示服务（隔离数据 `/tmp/p86-data`、
工作区 `/tmp/p86-workspace`），**50 / 50** 通过；新增单测 `src/profile-switch.test.ts`
**20 / 20** 通过。

## 1. 要解决的问题与方案选择

原先演示服务启动时按 `BIO_PROFILE` 装配一次 profile：`createProfileRuntime` +
`runtime.apply(profile)`。换专业必须改环境变量并重启进程；界面上没有任何入口，
而"同一二进制、不同 profile 得到不同工作环境"（ADR-0012）在产品上应当是可操作的。

**方案 A（本任务）**：

```
客户端点击「切换专业」
  → POST /api/profile/switch { profileId, confirm }
  → 服务端 runtime.dispose()（卸载旧插件/服务）→ runtime.apply(目标)
  → 200 后客户端 location.replace('/') 整页重载
  → 新页面从 /api/profile 读新 profile，按新 clientModules 重新装配界面
```

**为什么不做方案 B（原地无重载热切换）**：客户端插件没有卸载编排
（`loadClientPlugins` 只有加载），面板/命令/事件订阅的清理责任没有任何契约。
原地切换要求每个插件都把自己从界面与依赖图里干净摘掉，当前没有任何测试能证明
这件事对所有插件成立。整页重载把"旧 profile 的客户端状态必须消失"变成结构性
保证；这是产品行为，不是实现偷懒。服务端已经具备 `dispose()` 后再次 `apply()`
的能力（本次在 `loader-adapter` 之上实测 struct ↔ cad-only 多轮往返，见验收日志）。

## 2. 切换契约

### 2.1 端点

`POST /api/profile/switch`

```jsonc
// 请求
{ "profileId": "cad-only", "confirm": true }
// 成功 200
{
  "ok": true,
  "profile": { "id": "cad-only", "name": "仅 CAD", "description": "…" },
  "clientModules": [{ "id": "bio-plugin-cad", "client": "/plugins/bio-plugin-cad/index.js" }, …],
  "availableProfiles": [{ "id": "struct", "name": "结构设计" }, …],
  "persisted": true,
  // 只在"已经是目标 profile"时出现：
  "unchanged": true
}
// 失败：{ "error": { "code", "message", "field?" } }
```

| 情形 | 状态码 | code | 说明 |
|---|---|---|---|
| 成功切换 | 200 | — | `active` 已换成新环境并持久化 |
| 切到当前 profile | 200 | — | `unchanged: true`，**不** dispose/apply/写盘 |
| `profileId` 缺失 / 非字符串 | 400 | `profile-switch-invalid` | 可操作消息，field=`profileId` |
| 未知 profile | 400 | `profile-unknown` | 消息列出可用 id |
| 切换进行中再次切换 | 409 | `profile-switch-in-progress` | 串行保护，不会并发 dispose |
| 正在求解 / 有进行中的请求 | 409 | `profile-switch-busy` | 见 §2.2 |
| 有打开文档且未 `confirm:true` | 409 | `profile-switch-needs-confirm` | 消息写明"会关闭当前项目、未保存修改会丢失" |
| 目标 apply 失败（抛错 / 报告有 failed） | 500 | `profile-switch-failed` | 已回滚到原 profile，消息带失败原因 |
| 回滚也失败 | 500 | `profile-switch-rollback-failed` | 进入 `profile-unavailable`，需重启 |

### 2.2 保护

1. **进行中的请求**：入口按"每个会结束的 `/api/*` 请求 +1 / finally −1"计数；
   计数 > 0 时切换 409。SSE（`/api/struct/events`）是长连接不计入，否则页面一打开
   就永远不能切换；切换端点自身也不计入。
2. **打开文档**：`DocumentSession.active !== undefined` 时，没有 `confirm:true`
   拒绝。服务端不知道浏览器里的「● 未保存」标记，所以 `confirm` 由客户端在
   用户确认后显式给出（客户端也只在真有未保存标记时才弹确认）。
3. **串行**：状态机只有一个 `switching` 布尔；第二次请求直接 409。

### 2.3 顺序与失败回滚

```
switching = true
active = null                // 从此所有 /api/* 走 503 profile-switching
await runtime.dispose()
resetSession()               // 换新 DocumentSession；清 bench 模型/几何缓存
await runtime.apply(target)
  ├─ 报告 failed 非空 / 一个插件都没装上 → 视同失败
  ├─ buildProfileEnvironment(target)：能力表 + clientModules + 客户端模块目录
  ├─ active = 新环境；onChange 同步重挂结构事件桥
  └─ 原子写 DATA_DIR/active-profile.json
失败：
  await runtime.dispose()    // 清理目标 apply 的残留条目
  await runtime.apply(原 profile)
  ├─ 成功 → active = 原环境；返回 500 profile-switch-failed（已回滚）
  └─ 失败 → active = null；返回 500 profile-switch-rollback-failed
```

两个实现细节：

- **`active = null` 发生在 dispose 之前**（不是之后）。任务要求的"切换期间请求
  503"是目标；若等 dispose 完成才清空，dispose 期间到达的请求就可能读到旧能力
  并访问正在销毁的服务。发布 null 是同步的，Node 单线程下没有窗口。
- **装配报告 `failed` 非空也算失败**。`runtime.apply` 对"插件构造失败"不抛错，
  只在报告里记 failed（loader 已建 fiber 但不 ACTIVE）。只判断 `throw` 会把
  "cad-only 因缺 `DRAFT_MODULE` 没装出 CAD"当成成功——正是最该避免的静默失败。
  代价：启动时允许的"降级启动"（直接 `BIO_PROFILE` 启动只打警告）在**切换**路径
  上更严格；这是有意的，切换必须落在一个完整环境上。

### 2.4 持久化与启动优先级

`DATA_DIR/active-profile.json`（`DATA_DIR = BIO_DATA_DIR ?? ~/.bio`）：

```json
{ "profileId": "cad-only" }
```

- **原子写**：同目录临时文件（带 PID）→ `rename`；写失败不推翻已成功的切换，
  响应里 `persisted:false` + `warning`，并 console 报告。
- **启动优先级：`BIO_PROFILE` > 持久化选择 > `struct`。**
  - `BIO_PROFILE` 给了未知 id → **启动即抛错**（既有行为：部署配置写错要在启动
    时暴露，不能悄悄退回默认）；
  - 持久化 id 未知（profile 被删/改名）或文件损坏 → 警告 + 退回 `struct`，
    不阻塞启动；
  - 启动日志写明来源：`profile: cad-only（仅 CAD）；来源 persisted`。
  - 为什么 env 优先：显式环境变量是部署方的意图，被上一次界面选择悄悄覆盖会让
    "设了 env 却还是旧 profile"极难排查。若反过来（持久化优先），需要另立决策。
    当前语义下，设了 `BIO_PROFILE` 时界面切换仍会生效并持久化，但**重启回 env**。

## 3. 服务端路由的能力兜底

HTTP 层进入具体路由前先做两级检查：

```ts
// 1) profile 切换端点自己先处理（否则会被自己制造的 503 拦住，拿不到可判定 409）
if (url.pathname === '/api/profile/switch') { … }

// 2) 切换中 / 彻底失败：所有 /api/* 一律 503
if (url.pathname.startsWith('/api/')) {
  const fallback = profileUnavailableResponse(controller.unavailableReason())
  if (fallback) return json(503, fallback.body)
}
```

`profile-unavailable` 的消息是"上一次切换失败且回滚也失败，请重启演示服务；
上次成功保存的选择仍会生效"。

之后每个按能力分派的端点读**当前激活环境**的能力表；缺失时 503 + 可操作消息。
能力由装配报告（`applied` 里的插件 id）推导，**不再读 `host.ctx`**——切换后读
已销毁的服务是这类实现最典型的 500 来源。

| 能力 | 插件 | 缺失时 503 的端点（清单） |
|---|---|---|
| `structAnalysis` | `bio-plugin-struct-workbench` | `/api/state`、`/api/solve`、`/api/bench/solve`、`/api/workspace/save`、`/api/struct/state`、`/api/struct/events`、`/api/struct/open`、`/api/struct/document.json`、`/api/struct/document/open`、`/api/struct/export/results.csv`、`/api/struct/export/model.csv`、`/api/struct/undo`、`/api/struct/redo`、`/api/struct/member-references`、`/api/struct/members`、`/api/struct/nodes`、`/api/struct/restraints`、`/api/struct/links`、`/api/struct/preview-generate`、`/api/struct/generate`、`/api/struct/loads`、`/api/struct/patterns`、`/api/struct/load-cases`、`/api/struct/load-combinations`、`/api/struct/case-results`、`/api/struct/results/clear`、`/api/struct/definitions`、`/api/struct/definitions/material`、`/api/struct/definitions/section`、`/api/struct/definitions/import`、`/api/struct/libraries` |
| `cad` | `bio-plugin-cad` | `/api/draft`、`/api/draft/save`、`/api/draft/break-at-intersections`、`/api/draft/break-at-intersections-bytes`、`/api/draft/scene`、`/api/draft/scene/drop`、`/api/draft/scene/break`、`/api/draft/scene/trim`、`/api/draft/scene/extend`、`/api/draft/trim`、`/api/draft/extend`；`/api/draft/extract` 另需 `struct` |
| `ai` | `bio-plugin-ai` | `/api/ai/chat`、`/api/ai/verify` 返回 503；`/api/ai/status` 保持 200，但 `configured:false` + reason（状态查询不是错误） |

**不改写语义的两类**：

- `/api/drafts` 恒 200，`available: capabilities.cad` 表示"读图能力在不在"——
  它本来就是能力查询，不是"读不到就 503"的业务端点。
- `/api/struct/document/validate` 是纯校验器（不打开文档、不碰服务），保持可用；
  它不属于"按 profile 能力分派"的端点。

**profile 无关、正常运行时始终可用**（切换中仍按全局兜底 503）：
`/api/profile`、`/api/workspaces`、`/api/workspace/create`、`/api/workspace/files`、
`/api/workspace/roots`、`/api/settings*`、`/api/bench/model`、`/api/bench/geometry`、
静态文件。它们不读任何插件服务。

**503 文案统一追加下一步**：`appendProfileSwitchHint()` 对包含"没有装配"或
`capability-missing` 的 503 追加
`可在「文件 → 系统 → 切换专业」换到包含该能力的 profile。`
（已带指引时不重复；求解器缺内核等其它 503 原文不改写。）

## 4. 客户端行为

- **入口**：`/api/profile.availableProfiles.length > 1` 时，宿主注册
  `bio.profile.switch`，位置「文件 → 系统」（`order: 90`，在「设置」100 之前），
  大按钮 + 双向箭头图标。cad-only 下同样存在（那时没有任何专业插件）。
- **菜单**：模态对话框列出全部 profile，当前项显示「（当前）」且不可点；
  顶部写明"切换会重新装配服务端插件并整页重载；当前打开的项目会关闭，
  未保存修改会丢失"。
- **未保存确认**：点击非当前项时，若 `documentDirty`（与状态栏「● 未保存」
  同源，由 `setUnsaved` 维护）为 true → `window.confirm`
  「切换将关闭当前项目，未保存修改会丢失。确定切换到所选专业吗？」；
  取消则**不发任何请求**，菜单显示「已取消切换」。
- **请求**：`POST /api/profile/switch { profileId, confirm: true }`
  （客户端已做未保存确认；服务端的 `confirm` 是同一事实的显式表达）。
- **切换中**：命令 `title()` 变「正在切换…」、`enabled()` false，菜单所有行禁用，
  状态行显示「正在切换…」；防止连点/并发切换。
- **成功**：`location.replace('/')` —— **整页重载到根路径**，不保留旧
  `?workspace=`（cad-only 下旧的结构工作区 id 可能 404）。旧页面/旧插件实例由
  浏览器整体卸载，旧 profile 的面板与命令自然不存在。
- **失败**：状态行 + toast 原样显示服务端 `error.message`（如 409 需确认、
  500 已回滚原因），不切换、命令恢复可用。
- **新页面**：现有 `assemble()` 从 `/api/profile` 读新 `clientModules` 重新加载；
  无 `structAnalysis` 时不建结构工作台/工作区打开链，缺面板/能力由既有降级分支
  处理。`/api/profile` 与静态文件响应都是 `cache-control: no-store`。

## 5. 测试

### 5.1 单元测试（`examples/bio-demo-web/src/profile-switch.test.ts`，20 项）

覆盖决策点而非行覆盖：

- 成功切换的副作用顺序 `dispose → resetSession → apply(target)`；环境/能力/
  `clientModules` 重建；持久化一次；`onChange` 看到 `struct → null → cad-only`；
- 空文档无需 confirm；
- 有文档未 confirm → 409 `profile-switch-needs-confirm`，**dispose 未被调用**、
  未写盘、active 仍是 struct；
- 有文档 + `confirm:true` 允许；
- 进行中请求 → 409 `profile-switch-busy`，不销毁；
- 切换中再次切换 → 409 `profile-switch-in-progress`；
- 未知 profile → 400，不销毁；切到当前 profile → 200 `unchanged`，不销毁不写盘；
- 目标 apply **抛错**与**报告 failed** 两种失败都回滚到原 profile，500，
  不持久化新选择；
- 回滚也失败 → 500 `profile-switch-rollback-failed`、active=null、
  `unavailableReason()==='profile-unavailable'`、503 文案含重启指引；
- 切换期间 active=null、`profileUnavailableResponse('profile-switching')` 的
  503/code/message；
- 启动优先级 env > 持久化 > 默认；持久化未知 id / 损坏文件 → 告警 + 默认，
  env 未知 id → 抛错；
- `active-profile.json` 原子写：内容可读、无 `.tmp` 残留；
- 能力由装配报告推导；`clientModules` 只下发 applied；能力缺失 503 提示幂等追加。

### 5.2 全仓回归

在 `feat-profile-switch` 上实际执行（2026-11-26）：

| 命令 | 结果 |
|---|---|
| `pnpm test` | exit 0；`packages/*/src` **2692 / 2692**、`packages/*/test` **262 / 262**、workbench client **756 / 756**、demo `examples/bio-demo-web/src` **525 / 525**（基线 505 + 本任务新增 20） |
| `pnpm run typecheck` | exit 0；joint/node wording 扫描 125 个 UI 源文件通过；21 个 test tsconfig 检查通过；各包 `tsc --noEmit` 通过 |
| `node scripts/i18n-coverage.mjs --json` | **1706 / 2715 = 62.84%**；`--check --threshold=0.628` 通过（AI 层加入后基线 62.84%） |

既有测试未放宽；新增测试不修改任何既有测试文件。i18n 扫描范围是
`packages/bio-ui/src` 与插件 `client/`，本任务新增中文文案都在 `examples/`
（不在统计口径内），覆盖率与基线一致（62.84%）。

### 5.3 真机验收（`p86-acceptance.mjs`，50 / 50）

| 步骤 | 断言（摘要） |
|---|---|
| 启动（无 BIO_PROFILE、无持久化） | `/api/profile` = struct；两项 availableProfiles；`cache-control: no-store`；启动日志来源 default |
| 磁盘项目 | `POST /api/workspace/create` 成功，`project.json` 落盘 |
| 首屏 | ribbon 出现「切换专业」；工作台打开门式刚架（4 构件）；刚打开时无「● 未保存」 |
| 真编辑 | `POST /api/struct/members` 改 beta → 状态栏出现「● 未保存」（真实 SSE） |
| 菜单 | 2 个 profile；「结构设计（当前）」+「仅 CAD」；截图 01 |
| 取消 | confirm 文案含「切换将关闭当前项目，未保存修改会丢失」；取消后 **0** 个 `/api/profile/switch` 请求；仍 struct；未保存标记仍在 |
| 确认切换 | 再次 confirm → 整页重载；`/api/profile`=cad-only；`clientModules` 只剩 cad/ai；能力表反转 |
| 旧端点 | `/api/struct/state` 503 + "没有装配结构工作台…可在「文件 → 系统 → 切换专业」…"；`/api/state` 503 `capability-missing`；未知 profileId 400 |
| cad-only 界面 | AI 面板可见；`window.__draftTools.list()` = 15 个真实 CAD 工具；无 `struct-workbench.*` / `bio-plugin-struct.viewport` 面板残留；无 `struct.*` 命令残留；状态栏 `profile cad-only`；截图 02 |
| 503 画面 | 浏览器打开 `/api/struct/state` 显示可操作 JSON；截图 03 |
| 切回 | 不弹确认（cad-only 无未保存标记）；title/`/api/profile`=struct；`/api/struct/state` 200 且有文档；CAD 基线端点仍 200；项目文件仍在磁盘、重新出现在工作区列表、`/api/state` 200；截图 04 |
| 重启 | 再次切到 cad-only → 停服 → 同 DATA_DIR、无 env 重启 → `/api/profile`=cad-only；启动日志来源 persisted |
| 控制台 | 0 error（除切换瞬间旧页面 `/api/struct/state` 的预期 503）；无非预期 4xx/5xx |

截图：`p86-01-switch-menu.png`（菜单 + 未保存状态）、
`p86-02-cad-profile.png`（cad-only 整页：CAD 工具栏 + AI + 状态栏）、
`p86-03-old-endpoints-503.png`（旧端点 503 JSON）、
`p86-04-switch-back.png`（切回 struct 整页）。
日志：`p86-verify-log.txt`。

## 6. 遗留与边界（如实记录）

1. **不做方案 B（原地热切换）**：整页重载是产品行为；不做无重载切换。
2. **浏览器缓存**：`/api/profile`、`/api/*` 与静态文件都是 `no-store`；但浏览器
   「后退」可能从 bfcache 恢复旧页面。当前不主动 `pageshow` 拦截；刷新即可恢复
   正确状态。若要彻底禁止，需要后续单独决策是否加 `Cache-Control`/bfcache 处理。
3. **profile 数据差异**：cad-only 没有结构工作台、求解器、多高层特化、工作区列表、
   文件管理器，因此切过去后**当前项目会关闭**；切回 struct 不恢复旧文档/旧撤销栈
   （会话已清空），需要从工作区重新打开。这是方案 A 的明确语义，不是数据丢失：
   项目文件在磁盘上，验收已验证可重新打开。
4. **CAD 工具数量**：任务描述写 16 个，基线 `c9b6ab4` 的
   `packages/bio-plugin-cad/client/tool-table.js` 实际 **15** 个
   （`cad.get_state` … `cad.fit_view`）。未改工具表（超出本任务所有权），
   验收断言按基线实际数量 15 并核对工具名。
5. **cad-only 没有"专属端点"**：CAD 基线（`bio-plugin-cad`）在 struct 与 cad-only
   两个 profile 里都有，所以"切回 struct 后 cad-only 端点 503"不成立。验收改为
   验证能力表反转 + struct 端点恢复 + CAD 端点两 profile 都可用。
6. **CAD 的未保存状态不参与二次确认**：`app.js` 的 `● 未保存` 判定只覆盖结构文档
   （工作台事件 + 文档签名）；CAD 编辑栈在 CAD 插件内部，本任务不改它的契约。
   因此 cad-only → struct 切换目前不弹确认；项目语义上 CAD 图纸来自外部文件，
   关页面不写回。
7. **`BIO_PROFILE` 优先于持久化选择**：设了 env 时界面切换仍生效并写盘，但重启
   回到 env。若希望 env 只作"默认值"，需要另立决策（优先级要改）。
8. **切换的 409 可能误伤**：任何进行中的 `/api/*` 请求都会让切换 409（SSE 除外）。
   客户端会显示服务端原文，用户稍后重试即可；没有做"等待请求结束再自动重试"。
9. **持久化写失败**：切换不失败，但响应 `persisted:false` + `warning`；界面目前
   在跳转前不会显示这个 warning（页面立刻重载），只在服务端日志留痕。
10. **回滚也失败**是终止态：`profile-unavailable` 需要重启进程；重启会按
    `active-profile.json` 回到上次成功保存的选择（如果文件可读）。
