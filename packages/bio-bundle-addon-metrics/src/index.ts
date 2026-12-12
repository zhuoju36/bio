/**
 * `@building-in-one/bio-bundle-addon-metrics` —— 建筑方案经济技术指标的官方 addon。
 *
 * 只做数据与组合：暴露清单（`METRICS_ADDON`）与"base + addon → profile"的
 * 便捷函数。不涉及 UI、安装或插件业务代码。
 */

export { METRICS_ADDON, METRICS_ADDON_LAYER_ID } from './manifest.ts'
export { createArchSchemeMetricsProfile } from './profile.ts'
