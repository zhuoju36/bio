/**
 * `@building-in-one/bio-plugin-files` —— 文件管理器的**服务端半边**。
 *
 * 本插件的能力全在客户端面板里（`client/index.js`）：通过宿主 facade 的
 * `api.registerPanel` 挂到右栏，数据来自演示服务的只读端点
 * `/api/workspace/files`。服务端不需要注册任何服务、工具、指标或 HTTP 路由，
 * 所以这里的 `apply` 是空的。
 *
 * 之所以仍然保留一个合法的 cordis 组件（而不是把清单 entry 直接指向
 * 客户端目录）：profile 清单的 `entry` 是**服务端**装载入口，loader 会
 * `import()` 它并 `ctx.use()`；返回一个带 `apply` 的对象是最小的合法形态。
 * 没有 `inject`：不依赖任何槽位，装不装都不影响其它插件。
 */

/** 插件 id，与 profile 清单、面板 id 前缀保持一致。 */
export const PLUGIN_ID = 'bio-plugin-files'

/** 最小 cordis 组件：服务端没有可注册的东西。 */
const plugin = {
  id: PLUGIN_ID,
  apply(): void {
    // 文件管理器是纯客户端面板插件；服务端不注册任何东西。
  },
}

export default plugin
