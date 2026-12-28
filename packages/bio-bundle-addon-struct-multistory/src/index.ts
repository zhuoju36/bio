/**
 * `@building-in-one/bio-bundle-addon-struct-multistory` —— 多高层结构官方 addon。
 *
 * 只做数据与组合：暴露清单（`STRUCT_MULTISTORY_ADDON`）与"base + addon → profile"的
 * 便捷函数。不涉及 UI、安装或插件业务代码。
 */

export { STRUCT_MULTISTORY_ADDON, STRUCT_MULTISTORY_ADDON_LAYER_ID } from './manifest.ts'
export { createStructMultistoryProfile } from './profile.ts'
