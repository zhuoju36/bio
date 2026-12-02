# 命令运行时迁移路线图（命令库 + 薄插件）

- 状态：Phase 0/1/2/3/4/5 已完成（Phase 2 = P342 二维试点；Phase 3 = P344
  三维接入；Phase 4/5 = P346 统一帮助/键位 + 清理重复历史/补全/parser 适配）
- 基线：`main@3bc4e66d`（Phase 0/1）、`main@40488106`（Phase 2 起点）、
  `main@481a97b3`（Phase 3 起点）、`main@5fcef740`（Phase 4/5 起点）
- 目标：把 2D 图纸、3D 建模与未来专业命令共用的**文本命令语义**抽成
  `@building-in-one/bio-command` 纯 TypeScript 库，再用 `bio-plugin-command`
  薄插件把能力接进宿主；`bio-ui` 的 `CommandDock` 继续只做**呈现与输入**。
- 非目标：把二维/三维业务、几何坐标语义、选择过滤、AI 会话合并进命令库；
  本批不迁移任何领域 provider。

## 1. 现状基线

命令相关实现分散在三个包。下表行数为 P346 收口后的 `wc -l`（迁移前基线见
`main@3bc4e66d`；标注“P346 后”的是本批变化最大的文件）：

| 文件 | 行数 | 角色 |
|---|---:|---|
| `packages/bio-ui/src/command-dock.ts` | 1140 | 共享命令坞壳：历史流、提示/chips、输入行、补全列表、键位 |
| `packages/bio-ui/src/command-service.ts` | 751（P346 后） | 宿主命令服务：provider 生命周期 + 注册表/解析/补全/历史/帮助/keymap |
| `packages/bio-command/src/help.ts` | 197（P346 新增） | 注册表帮助列表、搜索、详情与公共键位表（纯文本） |
| ~~`packages/bio-plugin-cad/client/command-dock.js`~~ | 575 | 2D 旧 dock 标签；**Phase 2 已删除**，改为 `command-provider.js` + 薄插件注册 |
| `packages/bio-plugin-cad3d/client/geo-commandline-dock.js` | 330（P344 后） | 3D 命令坞纯状态：消息缓冲、徽标映射、默认选项、样式 |
| `packages/bio-plugin-cad3d/client/command-provider.js` | 882（P346 后） | 3D `CommandProvider`：命令表/解析/执行/取消/帮助/重复状态/侧栏提示 |
| `packages/bio-plugin-cad3d/client/geo-commandline.js` | 499 | 3D 纯逻辑：别名、解析、历史、补全打分、重复命令（旧宿主回退路径） |
| `packages/bio-plugin-cad3d/client/geo-commandoptions.js` | 1395 | 3D 选项族：`cplane top`、`snap radius 12` 等 |
| `packages/bio-plugin-cad3d/client/geo-commandaliases.js` | 307 | 3D 自定义别名的本机存储 |
| `packages/bio-plugin-cad3d/client/geo-command-session.js` | 1950 | 3D 选择/子对象会话与写事务语义 |
| `packages/bio-plugin-cad/client/command-line.js` | 218（P346 后） | 2D 纯逻辑：别名、点坐标、文字（补全/历史已移出） |
| `packages/bio-plugin-cad/client/command-provider.js` | 382（P346 后） | 2D `CommandProvider`：命令元数据/解析/执行/取消/别名前缀补全/帮助桥 |
| `packages/bio-plugin-command/client/index.js` | 647（P346 后） | 薄插件：tab 注册、CommandDock 接线、统一键位默认文案 |

已有单测：`bio-ui/src/command-dock.test.ts`（545 行）、
`bio-plugin-cad3d/client/test/geo-commandline*.test.js`、
`geo-commandline-dock*.test.js`、`bio-plugin-cad/client/test/*command*` 等。

## 2. 共同点与差异

### 2.1 三个 dock 已经共用的交互

- 历史流常驻，按 `echo / result / hint / info / error` 五类着色与加前缀；
- 当前命令提示行 + 可点击 chips（2D「完成 / 取消」，3D「提示 / 选项」）；
- 输入行：Enter 提交、Esc 取消、↑/↓ 回看历史（默认只回看 `echo`）、
  Tab 补全、Ctrl/⌘+L 清屏、空输入空格 = Enter（AutoCAD 习惯）；
- 命令别名短名优先（`l`、`cp`、`ze`），大小写不敏感；
- 历史去重只去**连续重复**，容量约 100 条；
- 补全排序：精确 → 前缀 → 包含，同级保持注册顺序；
- 消息前缀/配色语义一致（`> `、`✕ `、`· `、`✦ `）。

2D 迁移前的 `command-dock.js` 在 `bio-ui.CommandDock` 可用时已经走壳
（`mountShell`）；P342 删除该文件，改由薄插件统一注册标签、2D 只提供
provider。3D 的 `geo-commandline-dock.js` 在 P328 也已完成壳迁移。
**壳与业务的分界已经在实践里存在**，缺的是壳下面那层可复用的语义库。

### 2.2 仍然分叉的部分

| 维度 | 2D 图纸 | 3D 建模 |
|---|---|---|
| 执行归属 | 视口是唯一状态源：`viewport.runCommandLine`；dock 只转发 | dock 内 `submitCore` 统一编排；`run(text)` 调已注册命令描述符 |
| 解析 | 别名（含中文）+ `x,y` / `@dx,dy` 点坐标 + 整行文字 | 别名/命令 id + `?` 帮助 + 选项族（`cplane top`、`snap radius 12`） |
| 会话 | 点序在视口里；通过 `bio:draft-command-*` window 事件同步 | 交互命令接管 `beforeSubmit` / `beforeEscape` / `onBackspace` / `onInput` |
| 补全 | 注册表候选按**别名前缀**收窄，返回字符串；多候选仍列成列表 | 直接用注册表富候选（别名/id/标题按 prefix+contains 打分） |
| 帮助 / 键位 | `?` 注册表列表 + 精确命令详情；说明行 = 公共键位 + 坐标差异 | `?` 选项族优先 + 注册表列表；默认提示 = 公共键位 + Backspace 差异 |
| 历史 | `bio-command` History（context `cad2d`） | `bio-command` History（context `cad3d`）；旧宿主浮层回退仍用本地环形缓冲 |
| 子对象 | 无 | 面/边/控制点选择、过滤、逐组分配、重选 |
| 预览 | 无逐字符预览 | `onInput` 驱动曲面拉伸等实时预览 |
| 侧栏 | 无 | 右侧「提示 / 选项」栏 + 可拖动分隔条（`promptTarget` / `chipsHost`） |
| 可用性 | 视口工具自身判断 | 命令描述符带 `enabled` + `disabledReason`；内核未就绪时解释原因 |
| 写事务 | 无统一闸门 | `activity.acquireWrite('command')`；AI 写入时拒绝并还草稿 |
| 别名持久化 | 无 | 自定义别名存 `bio.cad3d.commandaliases.v1`，不与内置别名冲突 |
| 运行时徽标 | 无 | 运行中/错误徽标，最短显示 600ms |

结论：**能共用的必须是无领域语义的那一层**——注册/别名/解析 token/补全/
历史/会话状态；坐标、子对象、预览、侧栏布局、写事务与执行器留给 provider
和宿主。把执行硬塞进库会重演 3D dock 与视口双重状态源的问题。

P344（Phase 3）之后：3D 的「执行归属」仍是 provider（`submitCommandLine`），
「侧栏布局」由薄插件按 provider 的 `layout: 'split'` 声明搭建，provider 只通过
`dock.subscribe(sink, context)` 推提示/chips/徽标。上表的**能力归属不变**，
变的只是注册权与渲染者——这也验证了「壳 → 命令服务 → provider」的分层没有
把领域语义吸进 `bio-command`。

P346（Phase 4/5）之后：帮助/键位/补全/历史也完成收敛——`?` 的内容来自
`registry.list()`，公共键位只存在于 `help.ts`；2D 的 Tab 仍按别名前缀收窄
（领域差异），3D 直接用注册表富候选；历史只有 `bio-command` History 一份。
parser 侧，3D 领域解析优先复用服务切好的 `CommandParseContext.tokens`，
自己的 tokenizer 只服务旧宿主回退路径。**没有**把坐标/选项族/子对象逻辑
搬进库。

## 3. 目标架构

```text
@building-in-one/bio-command        （纯 TS：无 DOM、无 three、无领域 import）
  registry.ts    命令注册/注销、别名、分组、可用性与禁用原因
  parser.ts      tokenizer（引号/空格/选项）+ 领域扩展点
  completion.ts  前缀/别名/id/标题匹配、稳定排序、富候选（可按 provider 条目）
  help.ts        （Phase 4 新增）注册表帮助/搜索/详情 + 公共键位表
  history.ts     per-context 历史、容量、去重策略、持久化接口
  session.ts     idle/prompt/select/execute/cancel 纯状态机
  providers.ts   CommandDefinition / CommandProvider / ParseResult / ExecuteResult
  index.ts

bio-ui/src/command-dock.ts          （保留）统一呈现与输入，不执行命令
bio-ui/src/command-service.ts       （Phase 2 新增，Phase 4/5 扩展）宿主命令服务：
  注册表/解析/补全/历史/会话/help/keymap/refreshProvider + provider 生命周期

bio-plugin-command                  （Phase 2 起可用薄插件）
  声明 bio.command.dock；只在有 provider 时注册「命令」dock tab；
  apply/卸载负责 tab 与 provider 订阅的完整生命周期；缺省键位文案读服务

bio-plugin-cad                     （Phase 2 二维试点，Phase 5 收口）
  只实现 CommandProvider（命令表/解析扩展/执行/取消/别名前缀补全/帮助桥/
  dock 事件桥）；不再自己注册 command dock tab

bio-plugin-cad3d                    （Phase 3 接入，Phase 4/5 收口）
  只实现 CommandProvider（命令表/解析扩展/执行/取消/帮助/补全/dock 声明）
  帮助只决定“选项族优先”，列表/详情/搜索/键位来自命令库
  不再自己注册 command dock tab；也不再渲染命令坞骨架
```

依赖方向：

```text
bio-ui  ──────────────►  bio-command（CommandService 直接依赖；CommandDock 仍只呈现）
bio-plugin-* ─────────►  bio-command + 宿主 UI
bio-command  ──✗──►     bio-ui / three / bio-plugin-* / 领域模型
```

规则：

- 命令库不 import `bio-ui`、`three`、任何 `bio-plugin-*` 或领域类型；
- 命令库不直接访问 `localStorage`、`window`、DOM、计时器；
- 领域扩展只通过 `CommandProvider` 与 parser extension 注册；
- 执行永远发生在 provider/宿主，库只产生状态与数据；
- 旧路径按 Phase 保留，验收通过后再删。

## 4. 契约

### 4.1 CommandDefinition

```ts
interface CommandDefinition {
  id: string                    // 稳定 id，大小写不敏感唯一（如 cad3d.geo.line）
  title: string                 // 人类可读标题
  aliases?: readonly string[]   // 短名/全拼；注册时归一化为小写，冲突即报错
  group?: string                // 分组 id（Ribbon 页/命令族）
  order?: number                // 组内顺序
  description?: string          // 补全行的弱化说明
  keywords?: readonly string[]  // 额外检索词（拼音、英文全称）
  icon?: string                 // 单字符/emoji，由展示层决定怎么渲染
  availability?: CommandAvailabilityInput // 静态布尔、对象或惰性函数
  meta?: Readonly<Record<string, unknown>> // 领域扩展（kind 等），核心不解释
}
```

可用性归一化：`{ available, reason }`。不可用且没给原因时补
「命令当前不可用。」；可用性回调抛错时**不抛出注册表**，而是
`available=false` + 可诊断原因（避免一次状态查询把整个 dock 打崩）。

重复/冲突错误（`CommandRegistrationError.code`）：

- `duplicate-id`：id 已存在（大小写不敏感）；
- `alias-conflict`：别名已被其他命令占用，或别名与某个命令 id 相同；
- `duplicate-group`：分组 id 重复；
- `invalid-definition`：空 id/title、别名含空白等。

### 4.2 CommandProvider

```ts
interface CommandProvider {
  id: string
  label: string
  commands(): readonly CommandDefinition[]
  // 领域解析扩展：拿到 token 后可产出坐标/子对象等类型化结果
  parse?(context: CommandParseContext): Readonly<Record<string, unknown>> | null
  // 执行由 provider 负责；库从不调用它以外的执行入口
  execute?(request: CommandExecutionRequest): ExecuteResult | Promise<ExecuteResult>
}

interface CommandExecutionRequest {
  commandId: string
  text: string          // 原始一行
  parse: ParseResult    // 已 token 化（含领域 extensions）
  session: CommandSessionSnapshot
}
```

P342 的宿主命令服务在**不改变库契约**的前提下，额外接受三个接线字段
（`CommandServiceProvider`，定义在 `bio-ui/src/command-service.ts`）：

```ts
interface CommandServiceProvider extends CommandProvider {
  cancel?(request): ExecuteResult | void | Promise<ExecuteResult | void>
  completion?(text: string, items?: readonly CommandCompletionItem[]): readonly (CommandCompletionItem | string)[]
  help?(context: CommandHelpContext): string | null | undefined  // P346
  historyContext?: string                       // 如 'cad2d'
  dock?: CommandProviderDock                    // 呈现元数据 + 事件订阅
}
```

`completion` 的 `items` 是命令服务按注册表算好的候选（P346）：provider 只能
收窄/映射（2D 只留别名前缀、返回字符串），不能另建一张命令表；没有该钩子
时服务直接返回富候选（3D）。

`help(context)` 拿到 `{ entries, query, keymap, format }`：`entries` 是本
provider 的注册表条目，`format` 是命令库的 `detail/list/search/resolve`。
3D 用它把选项族放在同名命令之前；2D 不实现，直接走默认渲染。`query` 与
`keymap` 已 trim/生成，provider 不再自己拼命令表或键位文案。

`CommandService` 在 P346 新增：

```ts
help(providerId: string, query?: string): string   // ? / ?命令
keymap(): string                                   // 公共键位文案
refreshProvider(providerId: string): boolean       // 别名等运行期元数据刷新
```

`dock` 只描述 tab 外观、`data-role`/类名、chips 与
`subscribe(sink, context)`/`initialPrompt()`；DOM 由薄插件建。命令库不知道
这些字段，因此 3D/未来 provider 仍可按自己的布局接线。

P344 在**同一契约**上补齐 3D 需要的宿主接线（仍然不进 `bio-command`）：

- `dock.layout: 'inline' | 'split'`：split 时薄插件搭「壳 + 右侧执行器栏 +
  竖分隔条 + 说明行 + 徽标」，侧栏宽度走宿主的 `setTabWidth`；
- `dock.onInput/onBackspace/onClearHistory`：接回既有会话的逐字符预览、
  空 Backspace 回退与 Ctrl+L 消息缓冲同步；
- `dock.pick: 'execute'`：确认候选后立即执行（3D 旧行为）；缺省只回填；
- `sink.setPrompt(prompt)`：动态提示 + chips（chips 的 `onClick` 由 provider
  绑定，薄插件不解释领域动作）；
- `sink.setBadge/open/close/isOpen/focus/setValue/value/insertText/submit/
  clearHistory/completionState`：把 `CommandDock` 的公开句柄映射成窄接口，
  供 3D 的 `window.__cad3dGeo.commandLine` 调试/验收面继续可用。

`ExecuteResult` 字段与 3D dock 的既有语义一一对应：

```ts
interface ExecuteResult {
  ok: boolean
  output?: string          // 写入历史流（result / error）
  executed?: boolean       // false = 拦截/未执行，不写入“重复上一命令”
  message?: string         // 仅提示、不写历史的失败原因
  pending?: Promise<unknown> // 长命令收尾
  restoreDraft?: boolean   // 写事务拒绝时把草稿还给输入框
  data?: unknown           // provider 自用
}
```

### 4.3 Parser / ParseResult

基础 tokenizer 只做四件事：空白分隔、单双引号、保留原始片段、识别选项。

```ts
interface ParseResult {
  ok: boolean
  raw: string
  tokens: readonly CommandToken[]  // value/raw/quoted/start/end
  command: CommandToken | null     // 第一个 token；空输入为 null
  positionals: readonly CommandArgument[]
  options: readonly CommandArgument[] // --name=value / --name value / -x 1
  error: CommandParseError | null  // 目前只有 unterminated-quote
  extensions: Readonly<Record<string, unknown>> // 领域解析结果，核心不解释
}
```

选项规则：

- `--name=value`、`--name value`、`-x 1`；裸 `--name` 是值为空的开关；
- `--` 之后全部按位置参数；
- `-1.5` 这类负数位置参数不会被误判成选项（单横线后必须是字母）；
- 引号内空格保留：`layer new "屋面 层"` 是一个 token；
- 未闭合引号返回 `ok:false` + 位置明确的错误，**不执行**；
- 不解析几何坐标、数值、子对象：这些由 `CommandParserExtension` 在
  provider 侧完成（例如 2D 的 `x,y` / `@dx,dy`、3D 的选项族）。

扩展点：

```ts
interface CommandParserExtension {
  id: string
  parse(context: CommandParseContext): Readonly<Record<string, unknown>> | null
}
```

扩展结果按 `id` 合并进 `ParseResult.extensions`；扩展抛错时只跳过该扩展，
不让领域 bug 把整行输入变成崩溃。核心永远不知道 `point` / `subobject`。

### 4.4 Completion

```ts
interface CommandCompletionItem {
  value: string          // 选中后回填输入框的稳定值（最短匹配别名/命令 id）
  label: string          // 富候选主标签（与 value 相同，便于直接交给 CommandDock）
  title: string
  aliases: readonly string[]
  id: string
  group: string | null
  kind: string           // 默认 'command'；可用 definition.meta.kind 覆盖
  detail: string | null  // definition.description
  icon: string | null
  score: number          // 越小越靠前
  available: boolean
  disabledReason: string | null
}
```

匹配与排序：

- 输入含空白（已经在写选项）→ 空数组，不干扰参数输入；
- 空输入默认不弹列表；`all: true` 时返回注册表全量（`?` 帮助用）；
- 精确：别名 0 < 命令 id 1 < 标题/关键词 2；
- 前缀：别名 3 < id 4 < 标题 5 < 关键词 6；
- 包含：别名 7 < id 8 < 标题 9 < 关键词 10；
- 同级：有别名者优先 → 注册顺序（`list()` 的分组/顺序）→ 保证稳定；
- 默认上限 8（`COMMAND_COMPLETION_LIMIT`），可配置；
- 不可用命令默认仍返回（`available:false` + 原因），`availableOnly` 可过滤。

`value` 的选择规则与 3D 现状一致：以输入开头的最短别名 → 以输入开头的
命令 id → 最短别名 → 命令 id。因此 `cp` + Tab 回填 `cp`，而
`cad3d.geo.poi` + Tab 不会退化成 `p`。

P346 的宿主适配：

- `completeCommandEntries(entries, query)` 与 `completeCommands(registry, …)`
  共用同一套打分/排序/回填；命令服务先按 provider 过滤条目，避免 2D/3D
  共用注册表时互相补出对方的命令；
- `CommandServiceProvider.completion(text, items)` 只允许**收窄/映射**：
  2D 保留迁移前的“别名前缀、返回短名”口径（`li` 只回填 `line`，不会因为
  `tool:polyline` 的 id 包含 `li` 冒出来），3D 不实现钩子、直接用富候选；
- 富候选字段（id/标题/别名）仍来自 provider 的 `commands()`，库不保存命令表。

### 4.5 History

```ts
interface CommandHistoryPersistence {
  load(context: string): readonly string[] | null | undefined
  save(context: string, texts: readonly string[]): void
}

interface CommandHistory {
  context: string
  push(text: string): readonly string[]
  entries(): readonly CommandHistoryEntry[] // { text, context, at }
  texts(): readonly string[]
  previous(): string | null  // ↑
  next(): string | null      // ↓：越过最后一条返回 null
  reset(): void              // 游标回到末尾
  clear(): void
  size: number
}
```

- **per-context**：`createCommandHistoryStore()` 按 `context` 惰性创建，
  默认 context = `default`；2D/3D/AI 各自独立；
- 容量默认 100，非法值回退默认；超出从最旧开始丢；
- 去重策略可配：`none` / `consecutive`（默认，Rhino 口径）/ `unique`
  （同一文本只留最近一次，移到末尾）；
- 空白输入不记录；
- 持久化只经注入接口（`load`/`save`），库不碰 `localStorage`；
- 持久化实现抛错、返回坏 JSON、返回非字符串数组都不影响历史可用性
  （坏数据忽略，下一次 `save` 覆盖）。

### 4.6 Session 状态机

状态：`idle | prompt | select | execute | cancel`。纯状态转移，**不执行命令**。

| 当前状态 | 转移 | 结果 | 说明 |
|---|---|---|---|
| `idle` / `cancel` | `start(commandId, step?)` | `prompt` | 开始新命令 |
| `prompt` | `advance(step)` | `prompt` | 下一步提示；step 递增 |
| `prompt` | `beginSelection(request)` | `select` | 等待对象/子对象选择 |
| `select` | `advance(step)` | `prompt` | 选择确认后进入下一步（清 selection） |
| `prompt` / `select` | `execute()` | `execute` | 交给 provider，库不调用 |
| `execute` | `complete(message?)` | `idle` | 成功收尾 |
| `execute` | `fail(message)` | `idle` | 失败收尾（失败原因必填） |
| `prompt` / `select` / `execute` | `cancel(reason?)` | `cancel` | 取消，保留 commandId |
| `cancel` | `dismiss()` | `idle` | 收起取消态 |
| 任意 | `reset()` | `idle` | 显式恢复（宿主卸载/断线） |

其余转移一律抛 `CommandSessionTransitionError`（带 `from`、`transition`、
`allowed` 与可操作中文原因）。快照字段：

```ts
interface CommandSessionSnapshot {
  state
  commandId: string | null
  prompt: { text, expects, step, options, preview } | null
  selection: { kind: 'object'|'subobject', min, max, filter, prompt } | null
  message: string | null
  revision: number
}
```

`expects` 取 `text | number | point | option | selection`，`preview` 是
provider 提供的回调，宿主在键入时调用；**状态机只透传、不调用**。

### 4.7 Help / Keymap（P346）

帮助是**注册表的渲染**，不是第四张命令表：

```ts
interface CommandHelpFormatOptions {
  title?: string                 // 缺省「命令（共 N 条，输入别名后回车）：」
  groups?: boolean               // 缺省 true；搜索结果传 false 保持相关度排序
  footer?: string | null         // 例如「键位：Enter 执行 · …」
}

searchCommandEntries(entries, query): readonly CommandListEntry[]
resolveCommandEntry(entries, token): CommandListEntry | null   // 完整 id / 别名精确
formatCommandDetail(entry): string                            // 标题 + id + 别名 + 不可用原因
formatCommandHelp(entries, options?): string
formatCommandKeymap(options?): string
COMMAND_KEYMAP: readonly { keys: string; action: string }[]
```

- `?` → `formatCommandHelp(registry.list())`：首行保持「命令（共 N 条…）」，
  按 `group` 分段；分组标签取服务声明的 `options.groups`，否则用 provider
  的 `meta.groupLabel`，再否则回退分组 id；不可用命令追加「（不可用：原因）」；
- `?<查询>` → `searchCommandEntries`（与补全同一套精确/前缀/包含等级）；
  查询恰好是完整 id/别名时给单条详情（兼容旧 `?line` / `?myline` 文案）；
- 3D 的 `?cplane`/`?mesh.weld` 仍是选项族说明：provider 的 `help()` 只把
  “选项族优先”这一条领域顺序放在注册表列表之前，列表/详情/搜索/键位全部
  由库产生；
- 键位只有一份常量表：Enter 执行、Esc 取消、Tab 补全、↑/↓ 历史、Ctrl/⌘+L
  清屏、? 帮助、空输入 Space/Enter 重复上一命令。2D 说明行追加坐标差异，
  3D 默认提示追加 Backspace 会话回退差异；
- 不新增命令面板/帮助浮层入口：仍然复用命令行的 `?`（键盘可达）与既有
  dock 输入框；帮助结果写进历史流，和普通命令输出同一位置。

## 5. 差异如何被契约覆盖（本批不实现领域 provider）

| 现有差异 | 契约落点 | Phase |
|---|---|---|
| 2D 点坐标 `x,y` / `@dx,dy` | parser extension → `ParseResult.extensions.cad2d`；`prompt.expects='point'` | 2（已完成，执行仍交视口） |
| 2D 整行文字（含空格） | parser 引号规则 + 会话 `expects='text'` | 2（已完成，执行仍交视口） |
| 3D 选项族 `cplane top` | `positionals/options` + provider 自己的族表；`?` 帮助的“族优先”顺序也在 provider | 3/4 |
| 3D 子对象选择 | `selection.kind='subobject'`、`CommandSelectionItem.subId` | 3 |
| 3D 实时预览 | `CommandPromptStep.preview`（透传回调） | 3 |
| 3D 右侧提示/选项栏 | `prompt.options`（富 chips）+ 宿主布局；**不进核心** | 3 |
| 3D 写事务闸门 | 执行前在 provider/dock 做；`ExecuteResult.restoreDraft` 回草稿 | 3 |
| 运行中徽标 / 最短显示 | dock 呈现层，核心不感知 | 3 |
| 3D 自定义别名持久化 | 存储仍归插件；注册表用 `refreshProvider` 重读 `commands()` | 5 |
| 2D 视口事件桥 | provider 的 execute/`CommandDock` 回调，不进核心 | 2（已完成） |
| 2D 别名前缀补全 | provider `completion(text, items)` 收窄注册表候选 | 5 |
| `?` 帮助 / 键位 | `help.ts` + `CommandService.help/keymap`；provider 只给元数据/领域顺序 | 4 |
| 可用性与禁用原因 | `CommandDefinition.availability` + completion/help 字段 | 1（已具备） |

原则：坐标/子对象/预览/写事务都是**领域能力**，核心只规定它们出现在
哪一层、以什么类型出现在快照里；任何领域 switch 不得出现在 `bio-command`。

### 5.1 AI 的边界

AI 面板的 `/plan`、`/stop`、`/compact` 是**会话控制命令**，不是几何命令：

- 不注册进几何命令 registry，不共享别名表、执行器、可用性；
- 不进入 `bio-command` 的 provider 契约；
- 只共享 UI/展示层：命令坞的历史行、提示/chips、富候选渲染样式；
- AI 自己的历史继续由 AI 面板持有（已有 `bio-ai.command-history.v1`）。
  若后续要统一，只复用 `history` 的接口与持久化注入，不把 AI 的输入语义
  塞进几何命令库。

## 6. 路线图

### Phase 0：基线与骨架（本批，已完成）

- 统计三套实现的行数/职责/差异（§1–2）；
- 建立 `packages/bio-command` 包与导出边界（无 DOM/three/领域依赖）；
- 建立 `packages/bio-plugin-command` 骨架（本批不进 profile）；
- 根工作区/`tsc -b`/typecheck 接线。

退出条件：`tsc -b` 0、包内无禁止依赖、文档评审通过。

### Phase 1：纯运行时（本批，已完成）

- `registry` / `parser` / `completion` / `history` / `session` / `providers`；
- 单测覆盖：注册冲突、别名、可用性、引号解析、补全排序、历史去重、
  状态机非法转移；
- 契约测试只依赖 `node:test`，不启动浏览器、不 import 2D/3D/bio-ui。

退出条件：`pnpm test` 中包测试全绿；库不出现 `document`/`window`/
`three`/`localStorage`/`bio-plugin-*` 字样（注释中的“不 import”除外）。

### Phase 2：薄插件 + dock 适配 + 二维试点（P342，已完成）

- `bio-ui` 新增 `createCommandService()`：把 `bio-command` 的注册表/解析/
  补全/历史/会话组装成宿主服务（`api.commands`），provider 增删可订阅；
- `bio-plugin-command` 客户端 `apply`：
  - 声明 `bio.command.dock` capability（profile 清单同时声明，双层可审计）；
  - 订阅 provider 列表；**只有存在带 dock 声明的 provider 时**才注册
    `bio-plugin-command.command`（key=`command`）标签；最后一个 provider
    注销时撤掉标签，不留空 tab；
  - 把 provider 声明的类名/`data-role` 落到 `api.ui.CommandDock` 壳上，
    输入/取消/补全/↑↓ 历史全部转发 `api.commands`；
- `bio-plugin-cad` 实现二维 `CommandProvider`：
  - `parse` 复用 `resolveCommandInput`（坐标/文字/别名），输出
    `extensions.cad2d`，不执行；
  - `execute` 原样调 `viewport.runCommandLine`；`cancel` 调
    `viewport.cancelCommand`；补全仍用 `completionCandidates`；
  - 历史 context = `cad2d`，文本历史由 `bio-command` History 持有；
    展示历史仍由 `bio:draft-command-*` 事件桥写入；
  - **删除** `client/command-dock.js`，不再调用 `api.registerDockTab`；
- profile：只有 `cad-only` 装配 `bio-plugin-command`（在 CAD 之前），
  `struct` / `arch-scheme` 不装；3D 的 `geo-commandline-dock` 原样保留，
  避免与二维争同一个 dock key；
- `examples/bio-demo-web` 装配 `api.commands`，并按 importmap + `/vendor/
  bio-command/` 下发同一份库构建产物。

**实现边界（有意不做）**：

- 没有把执行搬进命令服务：二维点序/工具状态仍在视口，服务只组装请求；
- 没有接 3D provider：`bio-plugin-cad3d` 继续自己注册 `bio-plugin-cad3d.
  commandline`（key 同样是 `command`，因此两个插件不能在同一 profile 同时
  注册命令标签；组合时由 provider/ profile 条件决定，见 Phase 3）；
- 没有把 AI 的 `/plan`、`/stop` 拉进几何命令注册表（§5.1 边界不变）。

退出条件：空插件装载/卸载无副作用；没有 provider 时不注册 tab；
2D 现有行为与定位器不变；p342 真机 51/51 + p235/p289/p294/p295/p301/
p314/p319/p328 回归全绿。

### Phase 3：3D provider 接入（P344，已完成）

- `bio-plugin-cad3d` 新增 `client/command-provider.js`，实现 `CommandProvider`：
  - `commands()`：既有命令描述符 + 只读状态命令，按命令 id 归并内置/自定义
    别名，派生命令定义（补全/注册表/会话用）；
  - `parse()`：复用 `parseCommandInput`（选项族/别名/`?`），输出
    `extensions.cad3d`，**不执行**；
  - `execute()`：复刻旧 dock 的 `submitCore` 顺序——交互会话拦截（选择/绘制/
    曲面/网格/曲线提示）→ 空输入重复上一命令 → `?` 帮助 → 写事务闸门 →
    既有 `submitCommandLine` → 历史回显/徽标/重复状态；
  - `cancel()`：旧 Esc 语义（先取消交互会话，再取消运行中命令）；
  - `completion()`：既有富候选（别名 + 命令 id + 标题，最多 8 条）；
  - `historyContext = 'cad3d'`，↑/↓ 回看改走 `bio-command` History（与 2D
    同一口径）；展示历史仍由 provider 的 sink 写进命令坞；
  - `dock` 只声明 split 骨架：壳 + 右侧执行器栏（`command-proposals`）+ 竖
    分隔条 + 输入框下方说明行 + 运行中/错误徽标 + 动态 chips；
- `bio-plugin-command` 渲染 split 骨架：`layout: 'split'` 时建
  `.bio-cmd-dock` 根、右侧栏、分隔条与说明行，把 `promptTarget`/`chipsHost`
  接到 `CommandDock` 壳；侧栏宽度写回 `setTabWidth`（沿用 P328 持久化）；
- **删除** 3D 自注册的 `bio-plugin-cad3d.commandline` dock 标签与
  `createCommandDockTab`；`geo-commandline-dock.js` 收成纯状态/样式（330 行）；
- profile：`arch-scheme` base bundle 增加 `bio-plugin-command` 层（在三维
  CAD 之前），`modeling` 复用同一组合；`cad-only` 仍只有 2D provider，
  `struct` 无命令 provider——三个 profile 都不存在 2D/3D 共存；
- 保留（实现边界）：执行/取消/选择/子对象/预览/写事务仍在 provider 与既有
  会话，命令库不解释几何；`data-role`/类名/键位/文案不变。

**实现边界（有意不做）**：

- 没有把 3D 的几何语义搬进 `bio-command`：provider 只做适配；
- 没有把「命令坞骨架」抽成 `bio-ui` 新原语：split 布局目前由薄插件按
  provider 声明搭建，侧栏定位器/类名仍归 3D 业务；
- 没有改选择/绘制会话的写事务与零写入语义，只把 `beforeSubmit`/
  `beforeEscape`/`onBackspace`/`onInput` 原样接回。

退出条件满：p344 真机 76/76；p235/p289/p297/p298/p301/p319/p324/p328 回归
全绿；补全排序与 `?` 帮助输出与现状一致；写事务拒绝仍还草稿。

### Phase 4：统一帮助 / 键位（P346，已完成）

- `bio-command` 新增 `help.ts`：`searchCommandEntries` / `resolveCommandEntry` /
  `formatCommandDetail` / `formatCommandHelp` / `COMMAND_KEYMAP` /
  `formatCommandKeymap`，帮助内容只读 `CommandListEntry[]`；
- `bio-ui` 命令服务新增 `help(providerId, query)`、`keymap()`、
  `refreshProvider(providerId)`；默认帮助按注册表渲染，provider 可给
  `help(context)` 只调整领域顺序；
- 3D provider 实现 `help(context)`：`?` = 选项索引 + 注册表列表；
  `?cplane`/`?mesh.weld` 仍是选项族说明；`?line` 给 id/别名详情；其余查询
  走注册表搜索；列表页脚统一追加键位；
- 2D provider 把 `?` 交给服务（内容来自注册表），并新增 `?line` 详情与
  `?li` 搜索；帮助结果经既有 `bio:draft-command-message` 事件桥进历史流；
- 键位文案收敛为一份：2D 说明行 = 公共键位 + `坐标 x,y / @dx,dy`；
  3D 默认提示 = 公共键位 + `空输入 Backspace 撤回/选择阶段`；
- **没有**新增命令面板/帮助浮层入口：仍是命令行的 `?` 与既有输入框，
  键盘可达性依赖 `CommandDock` 的输入焦点。

**实现边界（有意不做）**：

- 没有把 3D 选项族表搬进库：`formatOptionsIndex`/`formatOptionFamilyHelp`
  仍是领域 provider 的元数据；
- 没有引入帮助对话框/新标签：帮助结果就是一条历史记录；
- 2D 可用性仍由视口在 `runCommandLine` 里判断，help 只显示注册表提供的
  availability（2D 目前恒为可用）。

退出条件：p346 真机 ≥30 通过（帮助/搜索/键位、历史统一、补全、2D/3D
切换）；`?` 列表首行仍含「命令（共」；`?line`/`?myline` 的 id/别名详情
保持旧文案；两专业键位文案一致且差异有说明。

### Phase 5：清理重复 history / completion / parser（P346，已完成）

- 历史：2D/3D provider 都不再持有自己的 History；↑/↓、Ctrl+L 统一走
  `bio-command` History（context `cad2d`/`cad3d`）。删除 2D
  `command-line.js` 中已无调用的 `createCommandHistory`；
- 补全：2D/3D provider 删除自带的 `completionCandidates`/`rankCommandCandidates`
  路径；服务先算注册表候选，2D 用 `completion(text, items)` 只保留别名前缀
  口径，3D 直接消费富候选。富字段（id/标题/别名）仍来自 provider
  `commands()`，库不保存命令表；
- 运行期别名：3D `alias set/del` 后调用 `CommandService.refreshProvider`，
  让补全/帮助与解析/执行看到同一份别名；注册表失败时恢复旧快照；
- parser：`CommandParseContext` 增加已切好的 `tokens`；3D 领域解析优先复用
  这份 token（引号/空白规则只有库一份），`parseCommandInput` 只在旧调用方
  没给 token 时才自己分词；
- 删除重复代码：2D `command-line.js` 的补全/历史（253→218 行）；3D
  provider 的 completion 映射；`CommandService` 不再用全局注册表补全；
- **保留旧宿主回退路径**：3D `createGeoCommandLine` 在宿主没有
  `api.commands` 时仍用本地 `createCommandHistory`/`rankCommandCandidates`/
  `tokenizeCommandLine`；2D 没有命令服务时不注册假命令栏（P342 起既定行为）。

**实现边界（有意不做）**：

- 没有删除 3D 旧回退路径的 `rankCommandCandidates`/`createCommandHistory`/
  `tokenizeCommandLine`：它们只在旧宿主生效，属于兼容层而非第二事实源；
- 没有给 `bio-command` 增加性能基准脚本/包体对比数据；本批只跑单测、
  typecheck 与真机验收（见 §7/§10 的未做项）；
- 没有把 2D 的别名表改成注册表生成：`COMMAND_ALIASES` 仍是 2D 命令元数据的
  唯一来源，`commands()` 只做 shape 适配（避免在库里硬编码领域命令）。

退出条件：p346 真机全绿；p342/p344 的两个 profile 命令坞回归全绿；
`bio-command` 单测全绿；四类仓库门禁（build/typecheck/check:styles/
check:ai-tools）为 0。

## 7. 验收

每个 Phase 必跑：

- `./node_modules/.bin/tsc -b`（全仓 0 错误）；
- `pnpm run typecheck`（含新包 `tsconfig.test.json`）；
- `node --test packages/bio-command/src/*.test.ts`；
- 相关包测试（Phase 3/4 起）：`bio-plugin-cad3d`、`bio-plugin-cad`、
  `bio-ui`；
- 2D/3D 真机验收与既有 `p*-acceptance.mjs` 回归；Phase 2 为
  `p342-acceptance.mjs`（2D），Phase 3 为 `p344-acceptance.mjs`（3D），
  Phase 4/5 为 `p346-acceptance.mjs`（帮助/键位/历史/补全 + 2D/3D 切换）；
- P346 起新增的契约测试：`bio-command/src/help.test.ts`、
  `bio-command/src/completion.test.ts`（按条目补全）、
  `bio-ui/src/command-service.test.ts`（help/keymap/refreshProvider）、
  2D/3D provider 的帮助/补全/parse-token 用例；
- 定位器保持：`data-role="command-*"`、`cad-command-*`、
  `cad3d-commandline-choice`、`.bio-cmd-dock-*` 不得无故改名；
- 补全/历史/键位行为对照表（Tab 唯一候选、多候选列表、Enter 语义、
  Ctrl+L、空输入空格/回车）；P342 起二维 ↑ 回看的是 `bio-command` History
  中的**提交文本**（不再从展示历史里筛 echo），这是本 Phase 有意改变的一处，
  3D 在 Phase 3 迁移时再对齐同一口径。

## 8. 性能目标

- 纯函数、零 DOM：注册/注销 O(1)（别名冲突检查 O(别名数)）；
- 500 条命令时单次补全 < 2ms（Node 24，桌面级 CPU），空输入不扫描；
- 1KB 输入 tokenize < 0.5ms；解析不产生正则回溯；
- 历史 `push` 均摊 O(1)；容量上限内内存有界；
- 每次按键的补全不做跨命令全表正则，只做前缀/包含比较；
- 包体目标：`bio-command` 未压缩 < 40KB、min+gzip < 10KB（无运行时依赖）；
- 迁移后 dock 交互（键入→候选出现）不慢于现状 +10%。

## 9. 风险与缓解

| 风险 | 缓解 |
|---|---|
| 3D dock 1104→1544 行的语义被低估 | 先抽契约，执行/选择/写事务留在 provider；Phase 3 只做适配层 |
| 2D 视口是状态源，状态机可能变成第二事实源 | 2D 只用 registry/parser/completion/history；会话状态机不接管点序 |
| 补全排序与现状不一致 | 冻结排序等级与 `value` 回填规则，Phase 3 用现状测试对照 |
| 别名表冲突（2D `c` 与 3D `c` 语义不同） | 别名属于 provider，不跨插件共享；注册表按 provider 实例隔离 |
| 事件/定位器回归 | 保留 `data-role`、类名、键盘语义；先加契约测试再删旧码 |
| 空插件进入 profile 改变装配行为 | 本批不进 profile；Phase 2 由专业 profile 显式依赖并验收 |
| AI 面板被误并入几何命令 | 文档明确边界（§5.1）；AI 只复用展示层 |
| 领域类型渗入库 | 包级约束 + review checklist；parser extension 返回 `unknown` |
| 历史持久化破坏隐私/配额 | 库只接受注入接口；宿主决定存不存、存哪、怎么清 |
| 帮助出现第二张命令表 | `formatCommandHelp/formatCommandDetail/searchCommandEntries` 只接收 `CommandListEntry[]`；provider 的 `help()` 不持有命令数组 |
| 2D 补全被注册表“包含匹配”放大 | provider 用 `completion(text, items)` 收窄为别名前缀；p342 的 `li` 唯一回填作为门禁 |
| 帮助/补全在自定义别名后过期 | 3D `alias set/del` 调 `refreshProvider`；失败恢复旧快照；p346 验收覆盖新增/删除别名 |
| 两专业键位文案再次分叉 | 公共表只在 `help.ts`；`service.keymap()` 是唯一出口，p346 对比两个 profile 的文本完全相等 |

## 10. 交付清单 / 执行记录

### 10.1 全路线图累计交付

- `packages/bio-command`：`registry.ts`、`parser.ts`、`completion.ts`、
  `help.ts`、`history.ts`、`session.ts`、`providers.ts`、`index.ts`、单测；
- `packages/bio-ui`：`command-service.ts`（provider 生命周期 +
  注册表/解析/补全/历史/帮助/keymap/refreshProvider）；
- `packages/bio-plugin-command`：薄插件（tab 注册、CommandDock 接线、缺省
  键位文案）；Phase 0–3 进入各专业 profile；
- `packages/bio-plugin-cad` / `bio-plugin-cad3d`：`CommandProvider` 适配层；
- 本文件。

### 10.2 P346（Phase 4/5）交付

- 新增 `bio-command/src/help.ts` + `help.test.ts`；`completion.ts` 抽出
  `completeCommandEntries`；`parser.ts` 的 `CommandParseContext.tokens`；
- `command-service.ts` 新增 `help/keymap/refreshProvider`、per-provider
  条目过滤与 provider 收窄补全；`command-service.test.ts` 覆盖帮助/键位/
  别名刷新；
- 2D/3D provider：`?` 帮助、补全收窄/富候选、可用性映射、groupLabel、
  parse token 复用；删除 2D 无用补全/历史代码；
- `bio-plugin-command` 缺省键位文案读取服务；
- `docs/ui-mockups/real/p346-acceptance.mjs` + `p346-verify-log.txt`。

### 10.3 验证结果（P346）

- `./node_modules/.bin/tsc -b`：0；
- `pnpm run typecheck`：0（含 `help.test.ts`、`command-service.test.ts`）；
- `pnpm run check:styles` / `pnpm run check:ai-tools`：0；
- `node --test packages/bio-command/src/*.test.ts`：56/56；
- `packages/bio-ui` 命令服务/命令坞测试：31/31；
- 2D/3D provider + 命令栏纯逻辑测试：全部通过（见各包 `node --test`）；
- 真机：p346 76/76；p342 51/51；p344 76/76；其余回归见 §10.4。

### 10.4 回归记录

| 脚本 | 结果 | 日志 |
|---|---|---|
| p342（2D 命令坞） | 51/51 PASS | `p342-verify-log.txt` |
| p344（3D 命令坞） | 76/76 PASS | `p344-verify-log.txt` |
| p235（dock 标签/快捷键） | 73/73 PASS | `p235-verify-log.txt` |
| p289（曲面提示会话） | 105/105 PASS | `p289-verify-log.txt` |
| p298（曲线编辑提示会话） | 84/84 PASS | `p298-verify-log.txt` |
| p319（设计系统原语/命令坞） | 70/70 PASS | `p319-verify-log.txt` |
| p328（3D 命令坞 P328） | 84/84 PASS | `p328-verify-log.txt` |
| p346（帮助/键位/历史/补全） | 76/76 PASS | `p346-verify-log.txt` |
| p297（网格提示会话） | 124/124 PASS | `p297-verify-log.txt` |
| p301（3D 曲线/实体/SDF/捕捉） | 65/65 PASS | `p301-verify-log.txt` |

### 10.5 明确未做 / 风险

- 没有新增性能基准脚本或包体测量数据：本批只保证单测/真机不回归，§8 的
  数字仍是设计目标，不是本批实测值；
- 3D 旧宿主回退路径仍保留 `rankCommandCandidates`/`createCommandHistory`/
  `tokenizeCommandLine`；它们不在新宿主执行路径上，但仍是重复词法/排序代码，
  删除需要先确认没有旧宿主 profile；
- 2D 的可用性仍由视口在 `runCommandLine` 判断，帮助里 2D 命令恒显示可用；
  若要显示“当前工具不可用”，需要 provider 映射 `commandState()`（会改变
  help/completion 字段，留待后续）；
- 键位表是中文文案常量，未接 `bio-i18n`；多语言化需要把 `COMMAND_KEYMAP`
  改成 i18n key（本批不改，避免影响既有文案断言）；
- 自定义别名刷新只对 3D 的 `alias set/del` 接线；其它运行期元数据变化
  （如动态命令表）仍需要调用方显式 `refreshProvider`。
