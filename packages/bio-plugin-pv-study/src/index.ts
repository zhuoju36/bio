/** 插件 id（与配置清单、客户端模块保持一致）。 */
export const PV_STUDY_PLUGIN_ID = 'bio-plugin-pv-study'

/**
 * 光伏方案摘要插件的服务端半边。
 *
 * M0 的摘要完全来自 `pv.project.v1` 与 `pv-layout` 的同一份派生结果，不需要
 * 服务端服务、HTTP 路由或 AI 工具；保留最小合法 cordis 组件，使配置清单的
 * 服务端 `entry` 可以装载。M1 加入发电量、气象与报告后再登记服务与路由。
 */
const plugin = {
  id: PV_STUDY_PLUGIN_ID,
  apply(): void {},
}

export default plugin
