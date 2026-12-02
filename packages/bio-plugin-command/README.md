# @building-in-one/bio-plugin-command

命令运行时的**薄插件**。本包只做能力声明与 dock 生命周期接线，命令语义在
[`@building-in-one/bio-command`](../bio-command) 里，服务由宿主的
`createCommandService()`（`bio-ui`）提供，呈现继续由
[`bio-ui` 的 CommandDock](../bio-ui/src/command-dock.ts) 负责。

## 当前状态（Phase 2 / P342）

- 服务端 `src/index.ts`：稳定 id / capability / 空 `apply`（profile 清单的
  `entry` 要求一个合法 cordis 组件；命令运行时全在浏览器侧）；
- 客户端 `client/index.js`：
  - 在 `api.commands` 上声明 `bio.command.dock` capability；
  - 订阅 provider 列表，**只有存在带 `dock` 声明的 provider 时**才注册
    `bio-plugin-command.command`（key=`command`）标签；
  - provider 注销后撤掉标签；没有 provider / 没有 `api.commands` 时不注册，
    不留空 tab；
  - 把 provider 的 `data-role`/类名/chips 落到 `api.ui.CommandDock` 壳上，
    输入/取消/补全/↑↓ 历史全部转发宿主命令服务；
- 只被 `cad-only` profile 装配（在 CAD 之前）；`struct` / `arch-scheme` 不装。

## 为什么 tab 由本插件注册

同一个 dock 里 key 必须唯一（`bio-ui/src/dock.ts` 直接抛错）。2D 与 3D 都有
「命令」入口，如果各自注册 `key: command` 必然冲突。P342 起注册权收归本插件：
专业插件只向 `api.commands` 注册 `CommandProvider`，本插件决定标签的显隐。

3D 的 `geo-commandline-dock` 在 Phase 3 之前**继续自己持有标签**；因此当前
不会出现"本插件与 3D 同时注册"的 profile。未来组合时由 provider/ profile
条件决定，见路线图 Phase 3。

## 用法

宿主（`examples/bio-demo-web/public/app.js`）：

```js
import { createCommandService } from '/vendor/bio-ui/index.js'

const commandService = createCommandService()
const api = { /* … */, commands: commandService }
```

专业插件（`bio-plugin-cad`）只注册 provider：

```js
const off = api.commands.registerProvider(createCadCommandProvider({ viewportOf }))
```

## 契约与路线

- [命令运行时迁移路线图](../../docs/command-core-migration.md)
- AI 的 `/plan`、`/stop` 等会话控制命令**不并入**本插件的几何命令注册表，
  只共享 UI/展示层；边界见路线图 §5.1。
