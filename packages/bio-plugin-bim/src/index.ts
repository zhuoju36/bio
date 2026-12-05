/**
 * `@building-in-one/bio-plugin-bim` 的**宿主侧元数据**。
 *
 * 客户端插件是浏览器模块（`client/index.js`），不参与 TS 工程打包，所以这个
 * 宿主入口只导出稳定标识与端点前缀，供 profile 清单、验收脚本、服务端诊断
 * 共用。真正的界面/视口逻辑在 `client/`。
 *
 * 为什么不在这里再实现一份面板/路由：面板依赖 DOM/three，只能在浏览器跑；
 * 宿主入口保持零依赖，`profile-bundle` 与 CLI 才能在 Node 里安全 import。
 */

/** 插件 id，与 profile 清单、`/plugins/<id>/` 静态目录一致。 */
export const BIM_PLUGIN_ID = 'bio-plugin-bim'

/** `provides` 槽位：BIM 客户端能力（当前只向 profile 声明，没有宿主服务）。 */
export const BIM_PLUGIN_PROVIDES: readonly string[] = Object.freeze(['bim'])

/** capability 清单：只读查看。 */
export const BIM_PLUGIN_CAPABILITIES: readonly string[] = Object.freeze(['bim.view'])

/** 功能区页签 id。 */
export const BIM_RIBBON_TAB_ID = 'bim'

/** 四个面板 id（与 `client/index.js` 的 `BIM_PANEL_IDS` 一致）。 */
export const BIM_PANEL_IDS = Object.freeze({
  tree: 'bio-plugin-bim.model-tree',
  properties: 'bio-plugin-bim.properties',
  viewport: 'bio-plugin-bim.viewport',
  clash: 'bio-plugin-bim.clash',
})

/** IFC 只读路由前缀（宿主插件 `bio-plugin-ifc` 提供）。 */
export const BIM_IFC_API_PREFIX = '/api/ifc'

/** 客户端模块的相对入口（与 profile manifest 的 `client` 一致）。 */
export const BIM_CLIENT_ENTRY = './client/index.js'

/**
 * 宿主侧**空组件**。
 *
 * 本包的能力全在浏览器模块 `client/index.js`；但 profile 清单的 `entry`
 * 仍会被宿主按 cordis 组件装载（loader 要求"函数或带 apply 的对象"）。
 * 所以这里提供一个 no-op `apply`：宿主装配报告能记录插件/能力，Node 侧
 * 不创建任何服务、不碰 DOM/three。界面由清单的 `client` 字段单独下发。
 */
export interface BimPluginComponent {
  readonly id: string
  readonly provides: readonly string[]
  readonly capabilities: readonly string[]
  apply(): void
}

const plugin: BimPluginComponent = {
  id: BIM_PLUGIN_ID,
  provides: BIM_PLUGIN_PROVIDES,
  capabilities: BIM_PLUGIN_CAPABILITIES,
  // 纯客户端插件：宿主侧没有服务可提供。保留空 apply 是为了满足 loader 的
  // 组件形状；真正的面板/视口/命令在 client/index.js 里 apply(api)。
  apply(): void {},
}

export default plugin

/** 一份可直接写进诊断报告的插件元数据。 */
export interface BimPluginInfo {
  readonly id: string
  readonly provides: readonly string[]
  readonly capabilities: readonly string[]
  readonly panelIds: typeof BIM_PANEL_IDS
  readonly ribbonTabId: string
  readonly ifcApiPrefix: string
  readonly client: string
}

/** 返回插件身份的快照（只读；测试/诊断不直接读模块常量集合）。 */
export function describeBimPlugin(): BimPluginInfo {
  return {
    id: BIM_PLUGIN_ID,
    provides: BIM_PLUGIN_PROVIDES,
    capabilities: BIM_PLUGIN_CAPABILITIES,
    panelIds: BIM_PANEL_IDS,
    ribbonTabId: BIM_RIBBON_TAB_ID,
    ifcApiPrefix: BIM_IFC_API_PREFIX,
    client: BIM_CLIENT_ENTRY,
  }
}
