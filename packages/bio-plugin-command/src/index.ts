/**
 * `@building-in-one/bio-plugin-command` —— 命令运行时的**薄插件**。
 *
 * 本批（Phase 0/1）只建立骨架契约：id、capability、`apply` 的合法 cordis
 * 组件形态。它**不注册任何服务、面板、dock tab 或执行器**，也没有进入任何
 * profile——现在装载它应当只有“多了一个空组件”的效果，不改变 2D/3D/AI
 * 的装配与行为。
 *
 * 为什么先建骨架而不是直接接业务：命令库（`@building-in-one/bio-command`）
 * 刚建立，2D/3D 还没实现 `CommandProvider`。此时注册 dock tab 会得到空面板，
 * 还会提前改变 profile 的装配结果；先把“插件 id / capability / 生命周期”
 * 钉住，Phase 2 再在同一个入口上接线，避免到时候同时改库、插件和 profile。
 */

/** 插件 id，与 profile 清单、面板/命令 id 前缀保持一致。 */
export const PLUGIN_ID = 'bio-plugin-command'

/** 命令坞 capability：表示本插件能提供统一的命令 dock 适配层。 */
export const COMMAND_DOCK_CAPABILITY = 'bio.command.dock'

/** 未来 dock tab 的稳定 id；Phase 2 才注册，现在仅作为契约占位。 */
export const COMMAND_DOCK_TAB_ID = 'bio-plugin-command.command'

/** 本插件将来对宿主声明的 capability 清单（只读）。 */
export const COMMAND_PLUGIN_CAPABILITIES: readonly string[] = Object.freeze([
  COMMAND_DOCK_CAPABILITY,
])

export interface CommandPluginComponent {
  readonly id: string
  readonly capabilities: readonly string[]
  apply(): void
}

/**
 * 最小 cordis 组件。
 *
 * `apply` 保持空实现是**本批的交付内容**，不是遗漏：
 *
 * TODO(Phase 2)：注册 `bio.command.dock` capability 与 dock tab，把
 * `@building-in-one/bio-command` 的注册表/补全/历史/会话接到宿主。
 *
 * - 阻塞原因：本批只做 Phase 0/1；命令库刚建立，2D/3D 尚未实现 provider，
 *   现在注册 tab 只能得到空面板，并会提前改变 profile 的装配结果。
 * - 解除条件：Phase 2 排期 + 专业 profile 显式依赖本插件 + 至少一个
 *   provider（Phase 3 的 3D）能提供可执行的命令表。
 */
const plugin: CommandPluginComponent = {
  id: PLUGIN_ID,
  capabilities: COMMAND_PLUGIN_CAPABILITIES,
  apply(): void {
    // Phase 2 在此注册 capability / dock tab；现在刻意不做任何事。
  },
}

export default plugin
