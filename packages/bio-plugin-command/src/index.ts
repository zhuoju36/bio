/**
 * `@building-in-one/bio-plugin-command` —— 命令运行时的**薄插件**。
 *
 * Phase 0/1 建了服务端骨架；Phase 2（P342）把客户端半边接上：
 *
 *  - 客户端（`client/index.js`）在宿主命令服务上声明 `bio.command.dock`
 *    能力，并**只在存在带 dock 声明的 provider 时**注册底部「命令」标签；
 *  - 命令语义在 `@building-in-one/bio-command`，执行在专业插件（2D 试点是
 *    `bio-plugin-cad`），本插件只做 dock 生命周期与 `CommandDock` 适配；
 *  - 没有 provider / 宿主没有 `api.commands` 时不注册标签，也不画空面板。
 *
 * 服务端仍然不需要注册任何服务：命令注册表/历史/会话都在浏览器侧，由宿主
 * 的 `createCommandService()` 建立并经 `api.commands` 下发。保留一个合法的
 * cordis 组件是 profile 清单 `entry` 的要求（loader 会 `import()` 并 `ctx.use()`）。
 *
 * 能力声明有两层，缺一不可：
 *
 *  1. profile 清单的 `capabilities: ['bio.command.dock']`——装配期可审计；
 *  2. 客户端 `apply` 调 `api.commands.declareCapability(...)`——运行期可查询，
 *     且卸载时随插件一起撤销。
 */

/** 插件 id，与 profile 清单、面板/命令 id 前缀保持一致。 */
export const PLUGIN_ID = 'bio-plugin-command'

/** 命令坞 capability：表示本插件能提供统一的命令 dock 适配层。 */
export const COMMAND_DOCK_CAPABILITY = 'bio.command.dock'

/** dock tab 的稳定 id；客户端 `client/index.js` 有同一份常量（测试钉住一致）。 */
export const COMMAND_DOCK_TAB_ID = 'bio-plugin-command.command'

/** dock tab 的短期稳定 key（持久化/状态栏用）。 */
export const COMMAND_DOCK_TAB_KEY = 'command'

/** 本插件对宿主声明的 capability 清单（只读）。 */
export const COMMAND_PLUGIN_CAPABILITIES: readonly string[] = Object.freeze([
  COMMAND_DOCK_CAPABILITY,
])

export interface CommandPluginComponent {
  readonly id: string
  readonly capabilities: readonly string[]
  apply(): void
}

/**
 * 最小 cordis 组件：服务端没有可注册的东西。
 *
 * 客户端注册（capability + dock tab）在 `client/index.js`，因为命令坞是
 * 浏览器界面；把服务端 `apply` 留空也让插件可以在没有 DOM 的 Node 装配里
 * 正常装载（profile 装配测试与 `bio-host` 的 closed-loop 都走这条路）。
 */
const plugin: CommandPluginComponent = {
  id: PLUGIN_ID,
  capabilities: COMMAND_PLUGIN_CAPABILITIES,
  apply(): void {
    // 服务端无副作用：命令运行时由宿主客户端建立。
  },
}

export default plugin
