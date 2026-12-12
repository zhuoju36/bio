/**
 * `@building-in-one/bio-bundle-addon-site` —— 建筑方案场地规划的官方 addon。
 *
 * 只做数据与组合：暴露清单（`SITE_ADDON`）与"base + addon → profile"的
 * 便捷函数。不涉及 UI、安装或插件业务代码。
 */

export { SITE_ADDON, SITE_ADDON_LAYER_ID } from './manifest.ts'
export { createArchSchemeSiteProfile } from './profile.ts'
