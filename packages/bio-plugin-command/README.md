# @building-in-one/bio-plugin-command

命令运行时的**薄插件**。本包只做能力声明与生命周期接线，命令语义在
[`@building-in-one/bio-command`](../bio-command) 里，呈现继续由
[`bio-ui` 的 CommandDock](../bio-ui/src/command-dock.ts) 负责。

## 当前状态（Phase 0/1）

- 已建立插件骨架：`PLUGIN_ID`、`bio.command.dock` capability、空 `apply`；
- **未加入任何 profile**，装载本插件不产生运行时行为，也不改变 2D/3D/AI
  的装配结果；
- 没有依赖 `@building-in-one/bio-command`：本批没有可接线的数据流，提前加
  依赖会暗示一个不存在的入口。

## 为什么现在是空插件

现在注册 dock tab 只能得到空面板，并会提前改变 profile 的装配结果；先让
命令库的注册表/解析/补全/历史/会话稳定，再把插件当“能力入口”接上去。
空 `apply` 是刻意交付内容，不是遗漏：

- 阻塞原因：命令库刚建立，2D/3D 尚未实现 `CommandProvider`；
- 解除条件：Phase 2 排期 + 专业 profile 显式依赖 + 至少一个 provider
  （Phase 3 的 3D）能提供可执行的命令表。

## Phase 2 计划

1. 在 `apply` 里注册 `bio.command.dock` capability（按宿主 API 的实际形态）；
2. 注册 dock tab，把 `bio-command` 的补全/历史/会话快照映射到
   `bio-ui.CommandDock`；
3. 没有 provider 时显式提示“未装配命令运行时”，不静默渲染空面板；
4. 由专业 profile 显式依赖本插件，默认 profile 不启用。

## 契约与路线

- [命令运行时迁移路线图](../../docs/command-core-migration.md)
- AI 的 `/plan`、`/stop` 等会话控制命令**不并入**本插件的几何命令注册表，
  只共享 UI/展示层；边界见路线图 §5.1。
