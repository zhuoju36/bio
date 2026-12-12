/**
 * `@building-in-one/bio-plugin-site` —— 建筑方案场地规划的**服务端半边**。
 *
 * [ADR-0065](../../../docs/adr/0065-arch-scheme-site-planning.md) M0 只有契约与
 * 持久化：`SiteContext` 结构/校验、`userStrings` 读写与角色标记全部在客户端
 * 纯函数里（`client/site-context.js`），文档读写走 `bio-geo` 既有的
 * `/api/geo/state` 与 `/api/geo/document`。服务端不需要注册任何服务、工具、
 * 指标或 HTTP 路由，所以 `apply` 是空的。
 *
 * 为什么仍保留一个合法的 cordis 组件（而不是把清单 entry 直接指向客户端目录）：
 * profile 清单的 `entry` 是**服务端**装载入口，loader 会 `import()` 它并
 * `ctx.use()`；返回带 `apply` 的对象是最小的合法形态。没有 `inject`：不依赖
 * 任何槽位，装不装都不影响其它插件。
 *
 * M1（Ribbon「场地」页签、红线/退距、控高包络）与 M2（周边遮挡体标记、
 * 地形、`site.*` AI 工具）都是**客户端**能力：写文档走 `bio-geo` 既有的
 * `/api/geo/*`，工具经 `api.tools.register` 登记。服务端仍然没有要注册的东西，
 * 避免装出一个"声称能算而其实没有"的假服务。
 */

/** 插件 id，与 profile 清单、客户端模块、服务 id 前缀保持一致。 */
export const PLUGIN_ID = 'bio-plugin-site'

/**
 * 跨插件只读服务 id（ADR-0065 §2）。
 *
 * 客户端模块用它发布 `SiteContext`；这里导出同一常量，供服务端清单/文档与
 * 将来的工具面引用，避免两处字符串漂移。
 */
export const SITE_CONTEXT_SERVICE_ID = 'site.context.v1'

/** 能力标签（与 addon 清单的 `capabilities` 一致）。 */
export const SITE_CAPABILITY = 'site'

/** 最小 cordis 组件：M0 的服务端没有可注册的东西。 */
const plugin = {
  id: PLUGIN_ID,
  apply(): void {
    // M0 的校验/持久化都是客户端纯逻辑；服务端不注册任何东西。
  },
}

export default plugin
