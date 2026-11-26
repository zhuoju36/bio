# P103 CAD 的 DRAFT 模块：启动 / 切换预检

分支 `feat-draft-preflight`，基线 `main@44ef7ca`。真机验收脚本
[`p103-acceptance.mjs`](p103-acceptance.mjs) 自起/自停演示服务（隔离数据目录
`/tmp/p103-*-data`、工作区 `/tmp/p103-*-workspace`），**35 / 35** 通过；新增单测
`src/draft-module.test.ts` **17 / 17**、`src/profile-switch.test.ts` 新增 7 项
（**28 / 28**）。

> 端口：脚本默认 `5149`；本次实际跑在 **5151**——复跑时 5149 被并行的
> `bio-wt/design-p2` worktree 演示服务占用，按"不动别人进程"的约定改用
> `BIO_P103_PORT=5151`。三个场景与端口无关。

## 1. 问题：启动看似正常，切 cad-only 才在 dispose 之后炸

`bio-plugin-cad` 的构造函数要求 `draft_io.js` 路径（manifest 配置
`draftModule` 或环境变量 `DRAFT_MODULE`）。缺失时 loader 的行为是**条目已建、
fiber 未进入 ACTIVE**，`apply()` 不抛错，只在装配报告里记一条
`bio-plugin-cad（…构造失败…）`。

而 `struct` profile **故意不装 CAD**（`profiles.ts` 的 `STRUCT_PROFILE` 只有
AI + 结构层），于是：

| 操作 | 修复前 |
|---|---|
| `BIO_PROFILE=struct`（不设 `DRAFT_MODULE`） | 正常启动——看起来环境没问题 |
| 界面「文件 → 系统 → 切换专业」到 `cad-only` | `runtime.dispose()` **之后** `apply(cad-only)` 才失败；回滚虽成功，但用户只看到泛化的「装配失败：bio-plugin-cad（…）」，且已经被迫离开了原 profile |

这不是"缺少某个可选能力可以降级"的场景：**目标 profile 声明它需要 CAD，
部署环境却给不出内核**——应该在决定切换/启动之前就拒绝，并告诉用户补什么。

## 2. 解析器：`examples/bio-demo-web/src/draft-module.ts`

### 2.1 优先级

```
显式 DRAFT_MODULE  >  兼容别名 BIO_DRAFT_MODULE  >  没有
```

- 空串 / 纯空白视为「未设置」（与 CAD 插件 `config.draftModule || env` 同口径）；
- 主变量设置但无效时**不回退**别名：部署方写了主变量就是明确意图，静默用另一份
  配置只会让「设了却还是不对」更难查；
- **没有默认路径、没有自动探测**：平台不硬编码对 draft-rs 仓库位置的依赖。
  开发机真实路径只出现在 README / 验收脚本里；
- 插件 manifest 的 `config.draftModule` 仍由 CAD 插件自己优先使用；预检只处理
  环境变量，不会覆盖显式配置（见 §2.3）。

### 2.2 校验范围（只解析，不 import / 不执行）

| 检查 | 失败分类 `code` |
|---|---|
| 未设置任何变量 | `draft-module-missing` |
| 路径不存在（`realpath` 报 `ENOENT`） | `draft-module-missing` |
| 不是绝对路径（避免按进程 cwd 解析出不同文件） | `draft-module-unreadable` |
| 是目录 / 不是普通文件 | `draft-module-unreadable` |
| 扩展名不是 `.js`（`createRequire` 不能加载 `.mjs`） | `draft-module-unreadable` |
| 无读权限（`access(R_OK)` 失败） | `draft-module-unreadable` |

`realpath` 会解开符号链接：成功时返回真实路径。**不加载模块**——wasm 产物是否
可用（缺 `read_drawing`、wasm 损坏）仍由插件第一次使用时报错；预检只回答
"配置指向的是不是一个存在、绝对、普通、可读的 `.js` 文件"。

失败返回 `{ ok:false, code, reason, searched }`；`reason` 是可操作中文
（例如「DRAFT_MODULE=/x 不是绝对路径；相对路径会按进程工作目录解析…」），
`searched` 是按优先级查过的来源（主变量命中时不含别名）。

### 2.3 注入

- 启动 / 切换预检通过后，只有 `DRAFT_MODULE` **原本未设置**时才把解析到的
  realpath 写回 `process.env.DRAFT_MODULE`（`adoptDraftModulePath`）。
  别名命中时必须写回，否则「预检通过、装配仍缺路径」；
- 显式 `DRAFT_MODULE` 不被覆盖 → 满足「显式 env/config > 预检结果」。

## 3. 启动预检（`server.ts`）

位置：profile 解析之后、`createHost()` / `runtime.apply()` **之前**。

```
profile 含 bio-plugin-cad ?
  ├─ 否（struct）→ 不解析、不要求 DRAFT_MODULE，照常启动
  └─ 是 → resolveDraftModule
        ├─ 成功 → 写回路径（别名场景），打印一行「DRAFT 预检通过：…（来源 …）」
        └─ 失败 → 打印一次完整诊断，process.exit(1)
```

失败日志（真机原文，**只打印一次**）：

```text
[bio-demo] 启动预检失败：当前 profile（cad-only）需要 CAD 插件（bio-plugin-cad），但 DRAFT_MODULE 不可用：未设置 DRAFT_MODULE（也没有设置兼容别名 BIO_DRAFT_MODULE）。请设置 DRAFT_MODULE=/path/to/draft-rs/pkg/draft_io.js 后重启服务；不需要图纸时改用 BIO_PROFILE=struct 启动。
```

验收要求"不是 fiber 泛化错误"：日志里没有 `fiber` / `ACTIVE` / `装配失败`，
而是 profile、插件 id、缺什么、示例命令、退路五件事。

`BIO_PROFILE` 给了未知 id 时，`resolveStartupProfile` 仍抛错（沿用既有语义），
但 `server.ts` 捕获后补一行提示：**profile 未确定时不做 DRAFT 预检；若目标含
CAD，启动后仍需 `DRAFT_MODULE`**。持久化文件损坏/未知 id 仍只告警并退回
`struct`（struct 不需要 DRAFT）。

## 4. 切换预检（`src/profile-switch.ts` + `server.ts`）

`ProfileSwitchController` 新增可注入的 `preflight(target)`（本模块不直接读
环境变量，测试可钉住"失败时不 dispose"；真实解析在 `draft-module.ts`）。
`server.ts` 的接线：

```ts
preflight: (target) => {
  const result = preflightDraftModule({ profile: target, phase: 'switch' })
  if (result.ok) { adoptDraftModulePath(result); return undefined }
  return { status: result.status, code: result.code, message: result.message }
}
```

切换顺序（新增一步在最前）：

```
预检目标 profile（含 CAD 时解析 DRAFT_MODULE；失败 → 4xx，状态机原地不动）
→ active = null → dispose → resetSession → apply(target) → 发布新环境 → 持久化
```

- 失败**先于** `publish(null)` 与 `dispose()`：不出现半切换、不短时 503、
  不写 `active-profile.json`；
- 放在忙 / 未保存确认**之前**：缺外部资源是配置问题，再确认关闭文档、再等求解
  都不会变好，先告诉用户补什么；
- 切到当前 profile（幂等 `unchanged`）**不**触发预检；
- 成功路径不变：仍保留 `apply` 失败回滚（`profile-switch-failed` /
  `profile-switch-rollback-failed`）。

失败响应（与既有 profile-switch 契约一致，`409` 表示请求合法但当前部署环境
装不出目标 profile）：

| 情形 | 状态码 | `error.code` |
|---|---|---|
| 未设置 / 路径不存在 | 409 | `draft-module-missing` |
| 相对路径 / 目录 / 扩展名不对 / 不可读 | 409 | `draft-module-unreadable` |

消息（真机原文）：

```text
目标 profile（cad-only）需要 CAD 插件（bio-plugin-cad），但 DRAFT_MODULE 不可用：未设置 DRAFT_MODULE（也没有设置兼容别名 BIO_DRAFT_MODULE）。请设置 DRAFT_MODULE=/path/to/draft-rs/pkg/draft_io.js 后重启服务，或先切回 struct。
```

界面（`public/app.js` 既有逻辑）把它原样显示在对话框状态行 + toast，不改写成
笼统「切换失败」。

## 5. 测试

### 5.1 单元测试（新增 24 项）

`src/draft-module.test.ts`（17 项，决策点覆盖）：

- `profileNeedsCad`：struct 否 / cad-only 是；
- 解析成功返回 realpath、来源；符号链接按 realpath 解开；
- 未设置 → `missing` + `searched` 两个来源；主变量空串回退别名；
- 主变量无效**不回退**别名（错误暴露）；
- 不存在 → `missing`；相对路径 / 目录 / 无读权限 / 非 `.js` → `unreadable`；
- struct 预检不解析路径；cad-only 启动/切换文案分别含「当前/目标 profile」、
  示例命令、`BIO_PROFILE=struct` / 「先切回 struct」；
- 有效模块预检返回路径；`adoptDraftModulePath` 只在主变量未设置时写回，
  显式主变量优先，struct 不写。

`src/profile-switch.test.ts`（28 项 = 既有 21 + 新增 7）：

- 目标含 CAD + 未设置 → 409 `draft-module-missing`，`events` 为空
  （无 dispose / resetSession / apply）、未写盘、未 publish null、active 仍 struct；
- 路径不存在 → 409 `missing`；相对路径 → 409 `unreadable`；
- 目标不含 CAD（struct）→ 预检放行、切换成功（不要求 DRAFT_MODULE）；
- 模块存在 → 正常切换（dispose → resetSession → apply 顺序不变）；
- cad-only → cad-only（unchanged）不触发预检；
- 预检先于忙/确认保护（缺模块时先返回 `draft-module-missing`）；
- 既有 apply 抛错回滚用例保留（失败原因改为与 CAD 无关的 femrs 构造失败，
  钉的是回滚契约本身，未放宽断言）。

### 5.2 全仓回归（本 worktree 实际执行，2026-11-26）

| 命令 | 结果 |
|---|---|
| `pnpm test` | exit 0；`packages/*/src` **2868**（基线 2868）、`packages/*/test` **289**、workbench client **822**、demo `examples/bio-demo-web/src` **624**（基线 600 + 本任务新增 24） |
| `pnpm run typecheck` | exit 0；joint/node wording、21 个 test tsconfig 检查、各包 `tsc --noEmit` 通过 |
| `pnpm run build` / `tsc -b` | exit 0 |
| `node scripts/check-design-tokens.mjs --self-test` | 新增违规 **0** |
| `node scripts/i18n-coverage.mjs --check` | exit 0；**1993 / 3023 = 65.9%**（与基线一致；本任务新增中文都在 `examples/bio-demo-web/src` 与文档，不在 i18n 扫描口径） |

### 5.3 真机验收（`p103-acceptance.mjs`，35 / 35）

| 场景 | 环境 | 断言（摘要） |
|---|---|---|
| A 启动失败 | `BIO_PROFILE=cad-only`，不设 `DRAFT_MODULE` | 进程 **exit 1**；日志含「启动预检失败」「当前 profile（cad-only）需要 CAD 插件」「未设置 DRAFT_MODULE」「DRAFT_MODULE=/path/to/draft-rs/pkg/draft_io.js」「BIO_PROFILE=struct」；**没有** `fiber`/`ACTIVE`/`装配失败`；「启动预检失败」只出现 1 次 |
| B 正常装配 | `BIO_PROFILE=cad-only` + 有效 `DRAFT_MODULE` | 启动日志「DRAFT 预检通过」（路径 + 来源）；`/api/profile` = cad-only、`capabilities.cad=true`、clientModules 含 `bio-plugin-cad`；`/api/draft?name=plan` **200**：backend `draft-io`、version `0.1.0`、**63 个图元**（模块真的加载）；页面标题「仅 CAD」、状态栏 `profile cad-only · 客户端插件 2` |
| C1 切换被拦 | `BIO_PROFILE=struct`，不设 `DRAFT_MODULE` | struct 正常启动、`cad=false`；界面点「切换专业 → 仅 CAD」→ **409**、`draft-module-missing`、消息含目标 profile / 缺什么 / 修法；对话框状态行显示原文；`/api/profile` 仍 struct、`/api/draft` 仍按能力 503；服务端日志无 `profile 切换：`（没有 dispose/apply）、进程存活 |
| C2 配置后成功 | 同一 `DATA_DIR`，带 `DRAFT_MODULE` 重启 | 同一 `POST /api/profile/switch` → **200**；`/api/profile` cad-only、`cad=true`；`/api/draft?name=plan` 200 |

控制台：**0 条非预期 error**。两条预期网络错误是（1）cad-only 下 AI 面板没有
`structWorkbench` 源时回退读 `/api/struct/state` 的**既有 503**（p86 起就存在，
与本次预检无关）；（2）C1 故意触发的 409。HTTP ≥400 恰好只有这两条。

截图：

- `p103-01-startup-missing.png`：场景 A 的真实启动日志（启动失败时没有页面可截，
  日志原样渲染）；
- `p103-02-switch-blocked.png`：场景 C1，切换对话框状态行 + 底部 toast 的
  409 可操作原文，界面仍是 struct；
- `p103-03-cad-ok.png`：场景 B，cad-only 正常装配：结构平面图 63 图元、
  `draft-io 0.1.0`、图层统计、`profile cad-only · 客户端插件 2`。

日志：[`p103-verify-log.txt`](p103-verify-log.txt)（脚本写）。

## 6. 改动边界

- 只改 `examples/bio-demo-web/{server.ts, src/draft-module.ts, src/draft-module.test.ts,
  src/profile-switch.ts, src/profile-switch.test.ts}`、demo README、本目录文档/截图/日志；
- **不改** `bio-plugin-cad` 本身（它的配置契约与报错保持原样）、不改
  `profiles.ts` 的 profile 层内容、不引入默认/硬编码路径、不碰质量源与属性面板；
- 启动预检发生在既有 femrs / UI 构建产物检查之后：若这些产物也缺，会先看到
  它们各自的可操作错误（不是本任务范围）。

## 7. 遗留 / 后续

1. **自动发现仍是未知数**：目前只做显式配置解析（`DRAFT_MODULE` /
   `BIO_DRAFT_MODULE`）。若以后要"自动找到 draft_io.js"，必须作为显式配置项
   （例如设置页「读取内核」或部署级配置中心）落地，不能在产品里猜路径；
2. 预检**不加载** wasm：路径正确但产物损坏时，错误仍会在第一次读图/写图时
   由插件抛出（可读的「不是 draft-io 的 WASM 产物」）；是否要在启动时导入校验
   需要先决定启动耗时与安全边界（执行第三方 JS）；
3. 当前只在启动/切换两个入口预检；设置页热改 `draftModule` 配置走 loader
   `entry.update → refresh`，失败仍是既有的"插件重建失败"呈现。若要同样前置，
   可在设置桥接层复用 `resolveDraftModule`；
4. `cad-only` 下 AI 面板回退 `/api/struct/state` 的 503 是既有行为（本次只在
   验收里标为预期），不在本任务范围；
5. 预检只看环境变量：若将来某个 profile 把 `draftModule` 写进 manifest `config`
   （而不是环境变量），预检需要同时读取组合后的 manifest config，否则会误报。
   当前 `profiles.ts` 的 CAD 清单没有写死路径，因此不受影响。
